// Types your messages into a game's own chat, for games without an OSC chatbox (Vintage Story and most others):
// it presses the game's chat key, types the message and presses Enter, through proccap.exe "type" mode.
// The helper only types when the game is the window in front, so nothing ever lands in another program.
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

const KEYS = { T: 0x54, Y: 0x59, Enter: 0x0d, '/': 0xbf }; // the chat keys you can pick (Windows key codes)
const MAX = 200; // longer messages go in pieces, since many games cut long chat lines

function helperPath() {
  const c = [process.resourcesPath && path.join(process.resourcesPath, 'proccap', 'proccap.exe'), path.join(__dirname, '..', '..', 'vendor', 'proccap', 'proccap.exe')].filter(Boolean);
  return c.find(p => fs.existsSync(p)) || null;
}
function pieces(text) {
  const out = []; let cur = '';
  for (const w of String(text).replace(/\s+/g, ' ').trim().split(' ')) {
    if (cur && (cur + ' ' + w).length > MAX) { out.push(cur); cur = w; } else cur = cur ? cur + ' ' + w : w;
  }
  if (cur) out.push(cur.slice(0, MAX));
  return out;
}

class GameChat {
  constructor(onResult) { this.onResult = onResult; this.proc = null; this.waiting = []; }
  start() {
    if (this.proc || process.platform !== 'win32') return !!this.proc;
    const exe = helperPath(); if (!exe) return false;
    const p = this.proc = spawn(exe, ['type'], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    let buf = '';
    p.stdout.on('data', d => {
      buf += d; let i;
      while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); this.onResult?.(line, this.waiting.shift()); }
    });
    p.on('exit', () => { if (this.proc === p) this.proc = null; });
    return true;
  }
  /** game: the program to type into (e.g. "Vintagestory.exe"), or '*' for whatever full-screen game is in front. */
  send(text, key, game) {
    if (!this.start()) return;
    const vk = KEYS[key] || KEYS.T;
    for (const t of pieces(text)) { this.waiting.push(t); this.proc.stdin.write(`${vk}\t${game || '*'}\t${t}\n`); }
  }
  stop() { try { this.proc?.stdin.end(); } catch { /* gone */ } this.proc = null; }
}

module.exports = { GameChat, KEYS, pieces };
