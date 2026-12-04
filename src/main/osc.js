'use strict';
// VRChat chatbox over OSC (VRChat's official OSC API, no mods): /chatbox/input and /chatbox/typing.
// VRChat must have OSC enabled (Action Menu > Options > OSC > Enabled).
const dgram = require('dgram');

const MAX = 144;          // VRChat chatbox character limit
const GAP_MS = 5000;      // every chatbox message stays up at least 5 s so people can read and take it in

function oscString(s) {
  const b = Buffer.from(s + '\0', 'utf8');
  return Buffer.concat([b, Buffer.alloc((4 - (b.length % 4)) % 4)]);
}
function oscMessage(address, args) {
  let tags = ',';
  const parts = [];
  for (const a of args) {
    if (typeof a === 'string') { tags += 's'; parts.push(oscString(a)); }
    else if (a === true) tags += 'T';
    else if (a === false) tags += 'F';
  }
  return Buffer.concat([oscString(address), oscString(tags), ...parts]);
}

/** Splits text into chatbox-sized pieces at word boundaries. */
function chunk(text, max = MAX) {
  const out = [];
  let rest = text.trim();
  while (rest.length > max) {
    let cut = rest.lastIndexOf(' ', max);
    if (cut < max * 0.5) cut = max;
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out;
}

/**
 * Your live chatbox message: each sentence is added to it the moment it's recognised (VRChat shows the message
 * growing, like someone editing it). Once it's full (144 characters), it stays exactly as it is for 5 s so people
 * can read it, then a new message starts with whatever you said meanwhile: you keep talking, nothing is lost.
 * After 10 s with nothing new, the next sentence starts a fresh message.
 */
const EDIT_GAP_MS = 1600;     // VRChat drops chatbox updates sent faster than this
const FULL_SHOW_MS = 5000;    // a full message stays up this long before the next one replaces it
const NEW_AFTER_MS = 10000;   // this long without a new sentence: start a fresh message
class LiveChat {
  constructor(chatbox) {
    this.cb = chatbox; this.msgs = []; this.shown = ''; this.shownAt = 0; this.lastSend = 0; this.lastAdd = 0;
    this.timer = null; this.notify = true; this.nextId = 1;
    this.onShow = null; // (message) each time a message appears or changes in the chatbox
  }
  add(text, { notify = true, onShown, original = null } = {}) {
    text = String(text || '').replace(/\s+/g, ' ').trim(); if (!text) return;
    const now = Date.now();
    this.notify = notify;
    let last = this.msgs[this.msgs.length - 1];
    if (last && !last.full && this.msgs.length === 1 && now - this.lastAdd > NEW_AFTER_MS) { this.msgs = []; last = null; }
    this.lastAdd = now;
    if (!last || last.full) { last = this.fresh(); this.msgs.push(last); }
    last.orig.push(original ?? text); if (original != null && original !== text) last.translated = true;
    const pieces = chunk(last.text ? last.text + ' ' + text : text);
    last.text = pieces[0];
    for (const p of pieces.slice(1)) { last.full = true; const t = last.translated; last = this.fresh(); last.text = p; last.translated = t; this.msgs.push(last); }
    if (last.text.length >= MAX - 8) last.full = true; // no room for another sentence
    if (onShown) last.cbs.push(onShown); // e.g. speak the translation when its words appear
    this.pump();
  }
  fresh() { return { id: this.nextId++, text: '', full: false, cbs: [], orig: [], translated: false }; }
  pump() {
    clearTimeout(this.timer); this.timer = null;
    const cur = this.msgs[0]; if (!cur) return;
    const now = Date.now();
    if (cur.full && this.shown === cur.text && this.msgs.length > 1) { // a full message has had its 5 s?
      const wait = this.shownAt + FULL_SHOW_MS - now;
      if (wait > 0) { this.timer = setTimeout(() => this.pump(), wait); return; }
      this.msgs.shift(); return this.pump();
    }
    if (cur.text !== this.shown) {
      const wait = this.lastSend + EDIT_GAP_MS - now;
      if (wait > 0) { this.timer = setTimeout(() => this.pump(), wait); return; }
      this.cb.raw('/chatbox/input', [cur.text, true, this.notify]);
      this.lastSend = now; this.shown = cur.text; this.shownAt = now;
      try { this.onShow?.(cur); } catch { /* ignore */ }
      for (const f of cur.cbs.splice(0)) { try { f(); } catch { /* ignore */ } }
      if (this.msgs.length > 1 || cur.text !== this.shown) this.timer = setTimeout(() => this.pump(), cur.full ? FULL_SHOW_MS : EDIT_GAP_MS);
    }
  }
  clear() { clearTimeout(this.timer); this.msgs = []; }
}

class Chatbox {
  constructor() {
    this.sock = dgram.createSocket('udp4');
    this.sock.on('error', () => {});
    this.host = '127.0.0.1'; this.port = 9000;
    this.queue = []; this.lastSent = 0; this.timer = null; this.gap = GAP_MS;
  }
  configure({ host, port } = {}) { if (host) this.host = host; if (port) this.port = Number(port); }
  raw(address, args) { this.sock.send(oscMessage(address, args), this.port, this.host); }
  typing(on) { this.raw('/chatbox/typing', [!!on]); }
  /** Queues a message; long text is split and sent in order, respecting VRChat's rate limit. */
  say(text, notify = true, onSent = null) {
    const pieces = chunk(text);
    // a piece that filled the chatbox (more of the message follows) gets 5 s on screen before the next one
    pieces.forEach((piece, i) => this.queue.push({ piece, notify, onSent: i === 0 ? onSent : null, full: i < pieces.length - 1 || piece.length >= MAX - 8 }));
    this.pump();
  }
  pump() {
    if (this.timer || !this.queue.length) return;
    const wait = Math.max(0, this.lastSent + this.gap - Date.now());
    this.timer = setTimeout(() => {
      this.timer = null;
      const m = this.queue.shift();
      if (m) {
        this.raw('/chatbox/input', [m.piece, true, m.notify]); this.lastSent = Date.now();
        this.gap = GAP_MS;
        try { m.onSent?.(); } catch { /* ignore */ }
      }
      if (this.queue.length) this.typing(true);
      this.pump();
    }, wait);
  }
}

module.exports = { Chatbox, LiveChat, chunk, oscMessage, MAX };
