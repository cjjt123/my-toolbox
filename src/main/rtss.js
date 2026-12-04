'use strict';
// Captions inside games through RivaTuner Statistics Server (RTSS, the free overlay that comes with MSI Afterburner).
// RTSS already draws its overlay inside games, exclusive-fullscreen DirectX 8/9 ones included (old games), and lets other programs hand it text the way hardware monitors show their readings. We only
// write text to RTSS's documented shared memory (proccap.exe "rtss" mode); RTSS does the drawing, so My Toolbox
// never hooks or injects into a game. RTSS's own settings (On-Screen Display position, zoom, colours, and which
// games it draws in) apply to the captions too.
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const MAX_LINES = 3;
const WRAP = 70; // characters per line on screen

function helperPath() {
  const c = [process.resourcesPath && path.join(process.resourcesPath, 'proccap', 'proccap.exe'), path.join(__dirname, '..', '..', 'vendor', 'proccap', 'proccap.exe')].filter(Boolean);
  return c.find(p => fs.existsSync(p)) || null;
}
function wrap(text) {
  const out = []; let line = '';
  for (const w of String(text).split(/\s+/).filter(Boolean)) {
    if (line && (line + ' ' + w).length > WRAP) { out.push(line); line = w; } else line = line ? line + ' ' + w : w;
  }
  if (line) out.push(line);
  return out;
}

class RtssCaptions {
  constructor(onStatus) {
    this.onStatus = onStatus; this.proc = null; this.status = 'off'; this.lines = new Map(); // seg -> { text, timer }
    this.sent = null; this.wanted = false; this.nextKey = 1;
  }
  setStatus(s) { if (s !== this.status) { this.status = s; this.onStatus(s); } }
  enable(on) {
    this.wanted = !!on && process.platform === 'win32';
    if (this.wanted && !this.proc) this.start();
    if (!this.wanted && this.proc) this.stop();
    if (!this.wanted) this.setStatus('off');
  }
  start() {
    const exe = helperPath();
    if (!exe) { this.setStatus('unsupported'); return; }
    this.setStatus('starting');
    const p = spawn(exe, ['rtss'], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    this.proc = p; this.sent = null;
    let buf = '';
    p.stdout.on('data', d => {
      buf += d; let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (l === 'rtss up') { this.setStatus('up'); this.sent = null; this.push(); }
        if (l === 'rtss down') this.setStatus('down'); // RTSS isn't running
      }
    });
    p.stdin.on('error', () => {});
    p.on('exit', () => {
      if (this.proc !== p) return;
      this.proc = null;
      if (this.wanted) { this.setStatus('starting'); setTimeout(() => { if (this.wanted && !this.proc) this.start(); }, 3000); }
    });
  }
  stop() { const p = this.proc; this.proc = null; try { p?.stdin.end(); } catch { /* gone */ } setTimeout(() => { try { p?.kill(); } catch { /* gone */ } }, 1500); }

  /** A live caption (still talking) or a finished line, keyed by sentence. */
  show(seg, text, final) {
    if (!this.proc) return;
    const key = seg ?? 'line' + this.nextKey++;
    const old = this.lines.get(key); if (old) clearTimeout(old.timer);
    const life = final ? 6000 + text.length * 60 : 8000; // same timing as the caption bar
    const entry = { text, timer: setTimeout(() => { this.lines.delete(key); this.push(); }, life) };
    this.lines.delete(key); this.lines.set(key, entry);
    while (this.lines.size > MAX_LINES) { const [k, v] = this.lines.entries().next().value; clearTimeout(v.timer); this.lines.delete(k); }
    this.push();
  }
  gone(seg) { const e = this.lines.get(seg); if (!e) return; clearTimeout(e.timer); this.lines.delete(seg); this.push(); }
  clear() { for (const e of this.lines.values()) clearTimeout(e.timer); this.lines.clear(); this.push(); }
  push() {
    if (!this.proc) return;
    const rows = [...this.lines.values()].flatMap(e => wrap(e.text)).slice(-MAX_LINES * 2);
    // RTSS takes Windows' ANSI text: plain quotes and dashes instead of typographic ones
    const text = rows.join('\n').replace(/[‘’ʼ]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/…/g, '...');
    if (text === this.sent) return;
    this.sent = text;
    try { this.proc.stdin.write(text ? 'T ' + text.replace(/\r?\n/g, '\\n') + '\n' : 'C\n'); } catch { /* restarting */ }
  }
}

module.exports = { RtssCaptions, wrap };
