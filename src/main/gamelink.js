// The handshake for sister mods: a game mod (like the Vintage Story one in mods/vintagestory) connects to My Toolbox
// on this PC only (127.0.0.1) and My Toolbox hands it each thing you say, so it goes straight into the game's chat —
// no key presses, so you keep moving while you talk.
// Protocol, one JSON object per line:
//   mod -> toolbox  {"hello":"mytoolbox-link","v":1,"game":"Vintage Story","mod":"1.0.0","pid":1234}
//                   (pid: the game's process, so "Automatic" can tell when its window is in front)
//   toolbox -> mod  {"ok":true,"v":1}
//   toolbox -> mod  {"chat":"what you said"}
const net = require('net');
const { execFile } = require('child_process');

// the program name ("REPO.exe") of a process, so a game picked by its .exe finds its mod
const exeOf = pid => new Promise(res => {
  if (!pid || process.platform !== 'win32') return res('');
  execFile('tasklist', ['/FI', 'PID eq ' + pid, '/FO', 'CSV', '/NH'], { windowsHide: true }, (e, out) => res(e ? '' : (String(out).match(/^"([^"]+)"/) || [])[1] || ''));
});

const PORT = 47621;
const VERSION = 1;

// the process whose window is in front (Windows); 0 when unknown
let frontPid = () => 0;
try {
  if (process.platform === 'win32') {
    const koffi = require('koffi'), user32 = koffi.load('user32.dll');
    const fg = user32.func('void * __stdcall GetForegroundWindow()');
    const tid = user32.func('uint32 __stdcall GetWindowThreadProcessId(void *hwnd, _Out_ uint32 *pid)');
    frontPid = () => { const h = fg(); if (!h) return 0; const p = [0]; tid(h, p); return p[0] || 0; };
  }
} catch { /* no koffi: Automatic falls back to VRChat */ }

class GameLink {
  constructor({ onChange, port = PORT } = {}) { this.onChange = onChange; this.port = port; this.server = null; this.mods = new Set(); }
  start() {
    if (this.server) return;
    this.server = net.createServer(sock => this.accept(sock));
    this.server.on('error', () => { this.server = null; }); // port taken: sister mods just won't connect
    this.server.listen(this.port, '127.0.0.1');
  }
  accept(sock) {
    let buf = '', mod = null;
    sock.setEncoding('utf8'); sock.setNoDelay(true);
    const hello = setTimeout(() => { if (!mod) sock.destroy(); }, 5000); // anything that doesn't say hello is dropped
    sock.on('data', d => {
      buf += d; if (buf.length > 65536) return sock.destroy();
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        let m; try { m = JSON.parse(line); } catch { continue; }
        if (!mod && m.hello === 'mytoolbox-link') {
          clearTimeout(hello);
          mod = { sock, game: String(m.game || 'a game').slice(0, 60), v: m.v | 0, pid: m.pid | 0 };
          this.mods.add(mod); sock.write(JSON.stringify({ ok: true, v: VERSION }) + '\n'); this.changed();
          exeOf(mod.pid).then(exe => { mod.exe = exe; });
        }
      }
    });
    const gone = () => { clearTimeout(hello); if (mod && this.mods.delete(mod)) this.changed(); };
    sock.on('close', gone); sock.on('error', gone);
  }
  changed() { this.onChange?.(this.games()); }
  games() { return [...new Set([...this.mods].map(m => m.game))]; }
  get connected() { return this.mods.size > 0; }
  /** the connected game running as this .exe, or null */
  byExe(exe) { return [...this.mods].find(m => m.exe && m.exe.toLowerCase() === String(exe).toLowerCase())?.game || null; }
  /** the connected game whose window is in front, or null */
  front() { const pid = frontPid(); return pid ? [...this.mods].find(m => m.pid === pid)?.game || null : null; }
  /** hands your message to that game's mod; false when it isn't connected */
  send(game, text) {
    if (!text) return false;
    const line = JSON.stringify({ chat: String(text) }) + '\n'; let sent = false;
    for (const m of this.mods) if (m.game === game) { try { m.sock.write(line); sent = true; } catch { /* closing */ } }
    return sent;
  }
  stop() { for (const m of this.mods) m.sock.destroy(); this.mods.clear(); this.server?.close(); this.server = null; }
}

module.exports = { GameLink, PORT, frontPid: () => frontPid() };
