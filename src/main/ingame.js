'use strict';
// Captions INSIDE a game's picture (works in exclusive fullscreen too), for games without anti-cheat.
// Order, every time: 1) the anti-cheat check (anticheat.js; anything found = never), 2) your answer for that game
// (asked once, remembered in settings.ingame.games), 3) only then load the caption add-on (native/ingame).
// The add-on reads the caption bar My Toolbox renders here (an off-screen page) through shared memory.
const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');
const { BrowserWindow } = require('electron');
const { checkGame } = require('./anticheat');

const W = 1100, H = 330, HEADER = 64, MAP_SIZE = 64 + 1920 * 600 * 4;
const OFF = { magic: 0, version: 4, width: 8, height: 12, stride: 16, frame: 20, visible: 24, quit: 28, heartbeat: 32, drawn: 36, api: 40 };

function vendorPath(file) {
  const c = [process.resourcesPath && path.join(process.resourcesPath, 'ingame', file), path.join(__dirname, '..', '..', 'vendor', 'ingame', file)].filter(Boolean);
  return c.find(p => fs.existsSync(p)) || null;
}

let k = null;
function kernel() {
  if (k) return k;
  const koffi = require('koffi'), lib = koffi.load('kernel32.dll');
  k = {
    CreateFileMappingW: lib.func('void *CreateFileMappingW(intptr_t file, void *sec, uint32 protect, uint32 hi, uint32 lo, const char16_t *name)'),
    MapViewOfFile: lib.func('void *MapViewOfFile(void *map, uint32 access, uint32 hi, uint32 lo, size_t n)'),
    UnmapViewOfFile: lib.func('bool UnmapViewOfFile(void *p)'),
    CloseHandle: lib.func('bool CloseHandle(void *h)'),
    copyIn: lib.func('RtlMoveMemory', 'void', ['uintptr_t', 'void *', 'size_t']),
    copyOut: lib.func('RtlMoveMemory', 'void', ['void *', 'uintptr_t', 'size_t']),
    address: p => koffi.address(p),
  };
  return k;
}

class Session { // one game: the shared memory, the caption page and the add-on
  constructor(pid, { preload, url, zoom }) {
    const kk = kernel();
    this.pid = pid;
    this.map = kk.CreateFileMappingW(-1, null, 0x04, 0, MAP_SIZE, `Local\\MyToolboxCaptions_${pid}`); // PAGE_READWRITE
    if (!this.map) throw new Error('couldn’t make the shared caption memory');
    this.view = kk.MapViewOfFile(this.map, 0xF001F, 0, 0, MAP_SIZE); // FILE_MAP_ALL_ACCESS
    this.addr = BigInt(kk.address(this.view));
    const w = Math.round(W * zoom), h = Math.round(H * zoom);
    this.put('magic', 0x4343544D); this.put('version', 1); this.put('width', w); this.put('height', h); this.put('stride', w * 4);
    this.put('visible', 1); this.put('quit', 0);
    this.frame = 0; this.beat = 0;
    this.win = new BrowserWindow({ show: false, width: w, height: h, frame: false, transparent: true, backgroundColor: '#00000000',
      webPreferences: { offscreen: true, preload, contextIsolation: true, sandbox: true, backgroundThrottling: false } });
    this.win.webContents.setFrameRate(30);
    this.win.webContents.on('paint', (_e, _dirty, image) => {
      const s = image.getSize(); if (s.width !== w || s.height !== h) return;
      const bgra = image.toBitmap(); // BGRA, premultiplied alpha
      kk.copyIn(this.addr + BigInt(HEADER), bgra, bgra.length);
      this.put('frame', ++this.frame);
    });
    this.win.loadURL(url.replace('index.html', 'subtitles.html') + '?desk=1');
    this.win.webContents.once('did-finish-load', () => this.win.webContents.setZoomFactor(zoom));
    this.timer = setInterval(() => this.put('heartbeat', ++this.beat), 1000);
  }
  put(field, v) { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0); kernel().copyIn(this.addr + BigInt(OFF[field]), b, 4); }
  get(field) { const b = Buffer.alloc(4); kernel().copyOut(b, this.addr + BigInt(OFF[field]), 4); return b.readUInt32LE(0); }
  inject() {
    const exe = vendorPath('inject.exe'), dll = vendorPath('mytoolbox_overlay.dll');
    if (!exe || !dll) return Promise.reject(new Error('the caption add-on is missing from this install'));
    return new Promise((res, rej) => execFile(exe, [String(this.pid), dll], { windowsHide: true, timeout: 15000 }, (err, _o, stderr) => {
      if (err) return rej(new Error(String(stderr || err.message).trim() || 'the game refused the caption add-on'));
      res();
    }));
  }
  /** Waits for the add-on to report which graphics API it hooked. */
  async waitHooked(ms = 8000) {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) { const api = this.get('api'); if (api) return api; await new Promise(r => setTimeout(r, 200)); }
    return 0;
  }
  close() {
    clearInterval(this.timer);
    try { this.put('quit', 1); this.put('visible', 0); } catch { /* gone */ }
    if (this.win && !this.win.isDestroyed()) this.win.destroy();
    const { view, map } = this; this.view = this.map = null;
    setTimeout(() => { try { kernel().UnmapViewOfFile(view); kernel().CloseHandle(map); } catch { /* gone */ } }, 3000);
  }
}

class InGame {
  constructor({ preload, url, getSettings, setSettings, onState }) {
    Object.assign(this, { preload, url, getSettings, setSettings, onState });
    this.supported = process.platform === 'win32' && !!vendorPath('mytoolbox_overlay.dll');
    this.session = null; this.pid = 0; this.state = { status: 'off' }; this.busy = false;
  }
  set(st) { this.state = st; this.onState(st); }
  key(exe) { return String(exe || '').toLowerCase(); }
  /** Called with the game My Toolbox is hearing (or null); does the check -> ask -> load order. */
  async update(game, { vrConnected }) {
    const s = this.getSettings().ingame || {};
    if (!this.supported || !s.enabled || !game || vrConnected) { // VR games draw to the headset, not through this
      this.stop(); this.pid = 0;
      this.set({ status: !this.supported ? 'unsupported' : !s.enabled ? 'off' : vrConnected ? 'vr' : 'no game' });
      return;
    }
    if (this.busy || (game.pid === this.pid && this.state.status !== 'ask')) return;
    this.busy = true;
    try {
      if (game.pid !== this.pid) this.stop();
      this.pid = game.pid;
      // 1) the anti-cheat check, every time, before anything else
      this.set({ status: 'checking', name: game.exe });
      const r = await checkGame(game.pid);
      const key = this.key(r.exe || game.exe), games = { ...(s.games || {}) };
      if (!r.ok) {
        games[key] = { name: r.name || game.exe, answer: 'blocked', found: r.found, at: Date.now() };
        this.setSettings({ ingame: { games } });
        return this.set({ status: 'blocked', name: r.name || game.exe, found: r.found });
      }
      // 2) your answer for this game
      const answer = s.games?.[key]?.answer;
      if (answer === 'no') return this.set({ status: 'declined', name: r.name, key });
      if (answer !== 'yes') return this.set({ status: 'ask', name: r.name, key, exe: r.exe, root: r.root, pid: game.pid });
      // 3) load the caption add-on
      await this.start(game.pid, r.name);
    } catch (e) { this.set({ status: 'error', name: game.exe, error: e.message }); }
    finally { this.busy = false; }
  }
  async start(pid, name) {
    const zoom = { s: 0.8, m: 1, l: 1.25 }[this.getSettings().subtitles.size] || 1;
    this.session = new Session(pid, { preload: this.preload, url: this.url, zoom });
    this.set({ status: 'loading', name });
    await this.session.inject();
    const api = await this.session.waitHooked();
    if (api === 11) this.set({ status: 'drawing', name });
    else { this.stop(); this.set({ status: 'not-d3d11', name }); }
  }
  /** Your answer to "put captions inside <game>?" */
  async answer(yes) {
    const st = this.state; if (st.status !== 'ask') return;
    const s = this.getSettings().ingame || {};
    this.setSettings({ ingame: { games: { ...(s.games || {}), [st.key]: { name: st.name, answer: yes ? 'yes' : 'no', at: Date.now() } } } });
    if (!yes) return this.set({ status: 'declined', name: st.name, key: st.key });
    this.busy = true;
    try { await this.start(st.pid, st.name); } catch (e) { this.stop(); this.set({ status: 'error', name: st.name, error: e.message }); }
    finally { this.busy = false; }
  }
  get drawing() { return this.state.status === 'drawing'; }
  drawn() { return this.session ? this.session.get('drawn') : 0; }
  stop() { if (this.session) { this.session.close(); this.session = null; } }
}

module.exports = { InGame };
