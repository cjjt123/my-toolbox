'use strict';
// "Hear others from" on Windows: only the game's sound, so YouTube, music and Discord aren't captioned.
// proccap.exe (native/proccap) records one program's sound with Windows' process loopback (Windows 10 2004+).
//   auto        the game: SteamVR's focused app in VR, otherwise a known social game that's playing sound;
//               with no game found, everything your PC plays
//   exe:<name>  that program only (waits while it isn't running)
//   loopback    everything your PC plays
const path = require('path');
const fs = require('fs');
const { spawn, execFile } = require('child_process');
const { NOT_GAME } = require('./stats');

// games people talk in; any VR game is found through SteamVR instead
const KNOWN = /^(vrchat|chilloutvr|resonite|neos|recroom.*|bigscreen|rec room|spatial|altspacevr|horizon.*|overte.*|interface|among us|lethal company|phasmophobia|content warning|sea of thieves|gorilla tag)\.exe$/i;
const NOT_THE_GAME = name => NOT_GAME.test(name.replace(/\.exe$/i, '')) || /^(vrchat-?.*helper|crashpad.*|.*overlay.*)\.exe$/i.test(name);

function helperPath() {
  const c = [process.resourcesPath && path.join(process.resourcesPath, 'proccap', 'proccap.exe'), path.join(__dirname, '..', '..', 'vendor', 'proccap', 'proccap.exe')].filter(Boolean);
  return c.find(p => fs.existsSync(p)) || null;
}

class GameAudio {
  constructor({ ourPids, focusPid, onPcm, onRoute }) {
    Object.assign(this, { ourPids, focusPid, onPcm, onRoute });
    this.exe = process.platform === 'win32' ? helperPath() : null;
    this.supported = !!this.exe;
    this.route = { kind: 'off' }; this.child = null; this.timer = null; this.sessions = [];
    this.pending = []; this.flushTimer = null; this.failed = new Map(); // pid -> time it failed, so we don't retry every tick
  }
  /** Programs with sound right now (for the picker): [{ pid, exe, active }] */
  listSessions() {
    if (!this.exe) return Promise.resolve([]);
    return new Promise(res => execFile(this.exe, ['sessions'], { windowsHide: true, timeout: 4000 }, (err, out) => {
      if (err) return res([]);
      const list = out.split(/\r?\n/).filter(Boolean).map(l => { const [pid, state, flow, exe, device] = l.split('\t'); return { pid: +pid, active: state === 'active', flow, exe, device }; });
      res(list);
    }));
  }
  /** Windows like OBS lists them: [{ pid, exe, title }] */
  listWindows() {
    if (!this.exe) return Promise.resolve([]);
    return new Promise(res => execFile(this.exe, ['windows'], { windowsHide: true, timeout: 4000, encoding: 'utf8' }, (err, out) => {
      if (err) return res([]);
      res(out.split(/\r?\n/).filter(Boolean).map(l => { const [pid, exe, ...t] = l.split('\t'); return { pid: +pid, exe, title: t.join(' ') }; }));
    }));
  }
  /** Makes the program's main window borderless full screen (window style only). */
  borderless(pid) {
    if (!this.exe) return Promise.resolve({ ok: false, error: 'Windows only' });
    return new Promise(res => execFile(this.exe, ['borderless', String(pid)], { windowsHide: true, timeout: 5000 }, (err, out, e2) =>
      res(err ? { ok: false, error: String(e2 || err.message).replace(/^error /, '').trim() } : { ok: true, size: String(out).trim().replace(/^ok /, '') })));
  }
  apply(listen) {
    this.listen = listen;
    const src = listen.source || '';
    if (!(src === 'auto' || src === 'loopback' || src.startsWith('exe:'))) { // a sound device (Linux, self tests)
      clearInterval(this.timer); this.timer = null; this.stopChild(); return this.setRoute({ kind: 'device' });
    }
    if (!this.supported || !listen.enabled) { clearInterval(this.timer); this.timer = null; this.stopChild(); this.setRoute({ kind: this.supported ? 'off' : 'loopback' }); return; }
    if (!this.timer) this.timer = setInterval(() => this.tick(), 3000);
    this.tick();
  }
  async tick() {
    if (this.ticking) return; this.ticking = true;
    try { await this.decide(); } finally { this.ticking = false; }
  }
  async decide() {
    const src = this.listen.source || 'auto';
    if (src === 'loopback') { this.stopChild(); return this.setRoute({ kind: 'loopback', why: 'chosen' }); }
    this.sessions = (await this.listSessions()).filter(s => s.flow === 'play');
    const ours = new Set(this.ourPids());
    const playing = this.sessions.filter(s => !ours.has(s.pid));
    const ok = pid => !(Date.now() - (this.failed.get(pid) || 0) < 15000);
    let target = null;
    if (src.startsWith('exe:')) {
      const want = src.slice(4).toLowerCase();
      target = playing.find(s => s.exe.toLowerCase() === want && ok(s.pid));
      if (!target) { this.stopChild(); return this.setRoute({ kind: 'waiting', exe: src.slice(4) }); }
    } else { // auto
      const focus = this.focusPid?.();
      if (focus && !ours.has(focus)) {
        const s = playing.find(x => x.pid === focus);
        if (s && !NOT_THE_GAME(s.exe) && ok(s.pid)) target = s;
      }
      if (!target) target = playing.find(s => KNOWN.test(s.exe) && ok(s.pid));
      if (!target) { this.stopChild(); return this.setRoute({ kind: 'loopback', why: 'no game' }); }
    }
    if (this.child && this.route.pid === target.pid) return;
    this.startChild(target);
  }
  startChild(t) {
    this.stopChild();
    const child = this.child = spawn(this.exe, ['capture', String(t.pid)], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    this.setRoute({ kind: 'game', pid: t.pid, exe: t.exe });
    child.stdout.on('data', d => this.push(d));
    let err = '';
    child.stderr.on('data', d => { err += d; });
    child.on('exit', code => {
      if (this.child !== child) return;
      this.child = null;
      if (code !== 0 && code !== 3) this.failed.set(t.pid, Date.now()); // couldn't record it: try again a bit later
      if (code !== 0 && code !== 3 && /error/.test(err)) this.lastError = err.trim().split('\n').pop();
      this.tick(); // the game closed (3) or failed: pick again right away
    });
  }
  stopChild() {
    if (!this.child) return;
    const c = this.child; this.child = null;
    try { c.stdin.end(); } catch { /* gone */ }
    setTimeout(() => { try { c.kill(); } catch { /* gone */ } }, 1000);
  }
  // send audio to the engine in ~64 ms pieces rather than every 10 ms
  push(d) {
    this.pending.push(d);
    if (!this.flushTimer) this.flushTimer = setTimeout(() => { this.flushTimer = null; const b = Buffer.concat(this.pending); this.pending = []; this.onPcm(b); }, 60);
  }
  setRoute(r) {
    const same = JSON.stringify(r) === JSON.stringify(this.route);
    this.route = r;
    if (!same) this.onRoute(r);
  }
  stop() { clearInterval(this.timer); this.timer = null; this.stopChild(); }
}

module.exports = { GameAudio };
