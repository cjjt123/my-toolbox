// Hidden engine window: captures your mic and the game's audio, cuts it into sentences when people stop
// talking, and recognises each one. "Best for each language" (the default) sends the sentence to the CPU models in
// the main process (asr.js: a language detector, then Parakeet / Parakeet Japanese / SenseVoice); languages they
// don't cover, or whose model is still downloading, use Whisper here, told which language it is.
// Results go to the main process, which translates and routes them.
import { CenterFocus } from './focus.js';
const tb = window.toolbox;
const SR = 16000, FRAME = 1024; // 64 ms blocks

/* ---- Whisper worker, with your own voice ahead of others in the queue ---- */
// A stuck sentence (the graphics driver resetting while games switch, say) must never freeze recognition: after
// a time limit the worker is thrown away and a fresh one takes over.
let worker = null, nextId = 1; const pending = new Map();
function newWorker() {
  worker = new Worker(new URL('./whisper-worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = ({ data }) => { const p = pending.get(data.id); if (!p) return; pending.delete(data.id); data.error ? p.reject(new Error(data.error)) : p.resolve(data); };
}
newWorker();
function resetWorker(why) {
  try { worker.terminate(); } catch { /* gone */ }
  for (const p of pending.values()) p.reject(new Error(why)); pending.clear();
  loadedModel = loadedDevice = null; status.whisper = 'standby'; status.device = null;
  newWorker();
}
const call = (msg, transfer, ms = 0) => new Promise((resolve, reject) => {
  const id = nextId++; pending.set(id, { resolve, reject });
  worker.postMessage({ ...msg, id }, transfer || []);
  if (ms) setTimeout(() => { if (pending.has(id)) resetWorker('speech recognition got stuck and was restarted'); }, ms);
});
const withLimit = (p, ms, what) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(what)), ms))]);

const queue = []; let busy = false;
function enqueue(job) {
  if (job.source === 'mine') { // yours go ahead of theirs, but stay in the order you said them
    let i = 0; while (i < queue.length && queue[i].source === 'mine') i++;
    queue.splice(i, 0, job);
  } else {
    // a finished sentence replaces any live caption still waiting for the same sentence
    if (!job.partial) for (let i = queue.length - 1; i >= 0; i--) if (queue[i].partial && queue[i].seg === job.seg) queue.splice(i, 1);
    queue.push(job);
    // if others talk faster than we can transcribe, drop the oldest of theirs rather than fall behind
    const theirs = queue.filter(j => j.source === 'others' && !j.partial);
    if (theirs.length > 3) queue.splice(queue.indexOf(theirs[0]), 1);
  }
  pump();
}
async function pump() {
  if (busy || !queue.length) return;
  busy = true;
  const job = queue.shift();
  try {
    const t0 = performance.now();
    let r = null;
    const best = settings.performance.models !== 'whisper';
    if (best || !job.language) {
      // the CPU models; in "Whisper only" this still tells Whisper the language (left to itself it often writes
      // Japanese and other languages as English)
      const a = await withLimit(tb.asr.run({ audio: job.audio, language: job.language, seg: job.partial ? job.seg : undefined, source: job.source, detectOnly: !best }), 40000, 'the speech models took too long').catch(e => { status.asrError = e.message; sendStatus(); return null; });
      if (a && status.asrError) { status.asrError = null; sendStatus(); }
      if (a && !a.fallback) r = { text: a.text, lang: a.lang, task: 'transcribe', model: a.model };
      else if (a?.lang && !job.language) job.language = a.lang;
    }
    if (!r) {
      if (!loadedModel) await loadWhisper();
      r = await call({ type: 'run', audio: job.audio, language: job.language, task: job.task, device: settings.performance.speech, model: loadedModel || 'whisper-base' }, [job.audio.buffer], 45000);
      r.task = job.task; r.model = loadedModel; whisperUsed = Date.now();
      if (r.device !== status.device) { status.device = r.device; sendStatus(); }
    }
    if (r.model !== status.lastModel) { status.lastModel = r.model; sendStatus(); }
    job.task = r.task;
    let text = clean(r.text);
    if (job.cut) text = text.replace(/[.。]$/, ''); // cut mid-thought (you kept talking): not the end of a sentence
    const extra = job.source === 'others' ? { seg: job.seg, pan: job.pan, partial: !!job.partial } : {};
    if (job.source === 'mine' && !settings.mic.enabled) { /* mic switched off meanwhile */ }
    else if (text) tb.engine.result({ source: job.source, text, lang: r.lang || job.language, task: job.task, ms: Math.round(performance.now() - t0), ...extra });
    else if (job.source === 'others' && !job.partial) tb.engine.result({ source: 'others', text: '', ...extra }); // tells the captions the line is gone
    else if (job.source === 'mine') tb.engine.result({ source: 'mine', text: '', task: job.task });
  } catch (e) { status.whisper = 'error: ' + e.message; sendStatus(); }
  busy = false;
  pump();
}

// Whisper invents these on silence, breathing and music.
const HALLUCINATIONS = /^(thank you|thanks for watching|thank you for watching|you|bye|okay|so|subtitles by.*|please subscribe.*|\.+|…)[.!?]*$/i;
function clean(t) {
  t = (t || '').replace(/\s+/g, ' ').trim();
  if (!t || /^[\[(*♪].*[\])*♪]$/.test(t) || HALLUCINATIONS.test(t)) return '';
  if (/(.{2,}?)\1{4,}/.test(t)) t = t.replace(/(.{2,}?)\1{3,}/g, '$1'); // stuck repeating
  return t;
}

/* ---- voice activity: adaptive noise floor, sentence ends after a pause ---- */
class Segmenter {
  constructor(source, onSegment) {
    this.source = source; this.onSegment = onSegment;
    this.floor = 0.005; this.sens = 0.5;
    this.pre = []; this.cur = null; this.above = 0; this.below = 0; this.level = 0;
    this.pan = null; // -1 left … +1 right while someone talks (stereo sources only)
    this.seg = 0;    // numbers each sentence, so live captions and the final line match up
  }
  audioOf(blocks) { const a = new Float32Array(blocks.length * FRAME); blocks.forEach((b, i) => a.set(b, i * FRAME)); return a; }
  // left/right balance of the voice, smoothed over the loud parts of the sentence
  balance(l, r) {
    if (l < 0 || !this.cur || this.below) { if (!this.cur) this.pan = null; return; }
    const al = Math.sqrt(l), ar = Math.sqrt(r);
    if (al + ar < 1e-4) return;
    const p = (ar - al) / (ar + al);
    this.pan = this.pan == null ? p : this.pan * 0.85 + p * 0.15;
  }
  // with a voice detector (this.vad), blocks go through it in order; without one, straight to push()
  feed(block, l = -1, r = -1) {
    if (!this.vad) { this.push(block); this.balance(l, r); return; }
    this.chain = (this.chain || Promise.resolve()).then(async () => {
      const p = await this.vad(block).catch(() => null);
      this.push(block, p); this.balance(l, r);
    });
  }
  push(block, prob = null) {
    let s = 0; for (let i = 0; i < block.length; i++) s += block[i] * block[i];
    const rms = Math.sqrt(s / block.length);
    this.level = Math.max(rms, this.level * 0.85);
    // loudness: the bar is set by the room's own noise (floor), with a low fixed minimum; once someone's talking,
    // softer syllables still count (so a quiet word doesn't end the sentence)
    const k = 4 - 2.5 * this.sens, minAbs = 0.006 - 0.005 * this.sens;
    const thr = Math.max(this.floor * k, minAbs);
    const eLoud = rms > (this.cur ? thr * 0.6 : thr);
    let loud = eLoud;
    if (prob != null) {
      // plus the voice detector: speech by its shape, however quiet (only true digital silence is ignored).
      // Sensitivity moves its bar, and once someone's talking a much lower bar keeps the sentence together.
      const start = 0.65 - 0.3 * this.sens;
      loud = eLoud || (rms > 0.0002 && prob > (this.cur ? start - 0.3 : start));
    }
    if (!this.cur) {
      if (!eLoud) this.floor = Math.max(0.0008, this.floor * 0.97 + rms * 0.03);
      this.pre.push(block); if (this.pre.length > 8) this.pre.shift(); // ~0.5 s before the voice was noticed: soft first words aren't lost
      this.above = loud ? this.above + 1 : 0;
      if (this.above >= 2) { this.cur = { blocks: [...this.pre], voiced: 2 }; this.below = 0; this.seg++; this.onStart?.(); }
      return;
    }
    this.cur.blocks.push(block);
    if (loud) { this.cur.voiced++; this.below = 0; } else this.below++;
    // live captions: the sentence so far, first after ~0.3 s of speech, then every ~0.8 s while they keep talking
    const n = this.cur.blocks.length;
    if (this.onPartial && loud && (this.cur.lastPartial ? n - this.cur.lastPartial >= 12 : n >= 10)) {
      this.cur.lastPartial = this.cur.blocks.length;
      this.onPartial(this.audioOf(this.cur.blocks), this.seg, this.pan);
    }
    const pauseEnd = this.below >= 11;                         // ~0.7 s of quiet ends the sentence
    const secs = this.cur.blocks.length * FRAME / SR;
    // never more than 15 s per piece; your own speech is also cut at the first breath after 6 s, so your chatbox keeps up
    const breath = this.softCutS && secs >= this.softCutS && this.below >= 3; // ~0.2 s of quiet, not a gap inside a word
    const tooLong = secs >= 15 || breath;
    if (pauseEnd || tooLong) {
      let { blocks, voiced } = this.cur, rest = null;
      if (!pauseEnd && !breath) {
        // 15 s without a breath: cut at the quietest moment of the last ~1.5 s instead of in the middle of a word,
        // and the rest starts the next piece (nothing is lost between the two)
        let best = blocks.length - 1, bestE = Infinity;
        for (let i = Math.max(8, blocks.length - 24); i < blocks.length; i++) { const e = energy(blocks[i]); if (e < bestE) { bestE = e; best = i; } }
        rest = blocks.slice(best + 1); blocks = blocks.slice(0, best + 1);
      }
      this.cur = null; this.pre = []; this.above = 0;
      if (voiced * FRAME >= SR * 0.35) this.onSegment(this.audioOf(blocks), this.seg, this.pan, !pauseEnd);
      else this.onCancel?.(this.seg);
      if (rest?.length) { this.cur = { blocks: rest, voiced: rest.length }; this.below = 0; this.seg++; this.onStart?.(); }
    }
  }
}

function energy(b) { let s = 0; for (let i = 0; i < b.length; i++) s += b[i] * b[i]; return s; }

// quiet speech recognises far better at a normal level: lift the sentence so its peak is ~0.5 (at most max x louder;
// other players can be very quiet, far away in the game)
function level(audio, max = 12) {
  let peak = 0; for (let i = 0; i < audio.length; i++) { const v = Math.abs(audio[i]); if (v > peak) peak = v; }
  if (peak < 1e-4 || peak >= 0.35) return audio;
  const g = Math.min(max, 0.5 / peak); for (let i = 0; i < audio.length; i++) audio[i] *= g;
  return audio;
}

/* ---- capture ---- */
let ctx = null;
async function audioCtx() {
  if (!ctx) { ctx = new AudioContext({ sampleRate: SR }); await ctx.audioWorklet.addModule(new URL('./capture-worklet.js', import.meta.url)); }
  if (ctx.state !== 'running') await ctx.resume();
  return ctx;
}
class Capture {
  constructor(name) { this.name = name; this.stream = null; this.node = null; this.key = ''; this.gen = 0; }
  async start(key, getStream, seg) {
    if (this.key === key && this.stream) return;
    this.stop();
    this.key = key;
    const gen = this.gen;
    const stream = await getStream();
    // switched off (or to another device) while the device was still opening: close this one, don't keep it
    if (gen !== this.gen) { stream.getTracks().forEach(t => t.stop()); return; }
    stream.getVideoTracks().forEach(t => t.stop());
    if (!stream.getAudioTracks().length) throw new Error('no audio in that source');
    const c = await audioCtx();
    const src = c.createMediaStreamSource(stream), node = new AudioWorkletNode(c, 'capture');
    node.port.onmessage = ({ data }) => { if (seg === micSeg) micBlockAt = Date.now(); seg.feed(seg === othersSeg ? othersBlock(data.block, data.L, data.R) : data.block, data.l, data.r); };
    src.connect(node); // the worklet outputs nothing, so nothing is played back
    this.stream = stream; this.node = node; this.src = src;
  }
  stop() {
    this.key = ''; this.gen++;
    try { this.src?.disconnect(); this.node?.disconnect(); } catch { /* gone */ }
    this.stream?.getTracks().forEach(t => t.stop());
    this.stream = this.node = this.src = null;
  }
}

const status = { whisper: 'standby', lastModel: null, device: null, mic: 'off', listen: 'off', devices: [], outputs: [], loopback: tb.platform === 'win32' };
const sendStatus = () => tb.engine.status(status);
let settings = null;

const mic = new Capture('mic'), others = new Capture('others');
// The mic can go quiet for good when Windows swaps audio devices (a headset or game taking over sound while you
// switch games) or Chromium pauses the audio engine. Live audio arrives every 64 ms, so 3 s without any means the
// mic is stuck: wake the audio engine, or reopen the mic.
let micBlockAt = Date.now();
setInterval(() => {
  if (!settings?.mic.enabled || !mic.stream) { micBlockAt = Date.now(); return; }
  const ended = mic.stream.getAudioTracks().some(t => t.readyState === 'ended');
  if (ctx && ctx.state !== 'running' && ctx.state !== 'closed') ctx.resume().catch(() => {});
  if (ended || Date.now() - micBlockAt > 3000) { micBlockAt = Date.now(); mic.stop(); apply(); }
}, 1000);
// Focus: only the person in front of you (focus.js). Needs the game's stereo sound; mono sources pass through.
const focus = new CenterFocus(0.4);
const othersBlock = (block, L, R) => (settings?.listen.focus && L && R ? focus.process(L, R) : block);
const micSeg = new Segmenter('mine', (audio, _seg, _pan, cut) => {
  if (!settings.mic.enabled) return; // never anything from a mic you've switched off
  const lang = settings.mic.language === 'auto' ? undefined : settings.mic.language;
  enqueue({ source: 'mine', audio: level(audio), language: lang, task: 'transcribe', cut });
});
micSeg.softCutS = 6;
micSeg.onStart = () => tb.engine.speechStart('mine');
micSeg.onCancel = () => tb.engine.result({ source: 'mine', text: '' });
// Whisper can translate straight into English itself, which is faster than a second model.
const othersTask = () => (settings.listen.target === 'en' ? 'translate' : 'transcribe');
const othersSeg = new Segmenter('others', (audio, seg, pan) => enqueue({ source: 'others', audio: level(audio, 40), language: undefined, task: othersTask(), seg, pan }));
othersSeg.softCutS = 10;
// other players are heard by a voice detector (vad-worker.js), not by loudness: quiet and far-away voices count.
// If it can't run (or answers too slowly), that block falls back to loudness.
{
  const w = new Worker(new URL('./vad-worker.js', import.meta.url)); // classic worker
  let id = 1, broken = false; const wait = new Map();
  w.onmessage = ({ data }) => { const p = wait.get(data.id); if (!p) return; wait.delete(data.id); if (data.error) broken = true; p(data.p); };
  w.onerror = () => { broken = true; };
  othersSeg.vad = block => (broken ? Promise.resolve(null) : new Promise(res => {
    const k = id++; wait.set(k, res); w.postMessage({ id: k, stream: 'others', block });
    setTimeout(() => { const p = wait.get(k); if (p) { wait.delete(k); p(null); } }, 250);
  }));
} // someone talking on and on: cut at their first breath after 10 s, so captions keep up
// closed captions: words appear while they're still talking, only when Whisper has nothing else to do
othersSeg.onPartial = (audio, seg, pan) => {
  if (settings.subtitles.mode !== 'cc' || busy || queue.length) return;
  enqueue({ source: 'others', audio, language: undefined, task: othersTask(), seg, pan, partial: true });
};
othersSeg.onCancel = seg => { if (settings.subtitles.mode === 'cc') tb.engine.result({ source: 'others', text: '', seg, partial: false }); };

const micConstraints = id => ({ audio: { deviceId: id && id !== 'default' ? { exact: id } : undefined, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
const rawConstraints = id => ({ audio: { deviceId: { exact: id }, echoCancellation: false, noiseSuppression: false, autoGainControl: false } });

// one settings change at a time: two overlapping runs could leave a device open after you switched it off
let applying = Promise.resolve();
function apply() { const run = applying.then(applyNow, applyNow); applying = run.catch(() => {}); return run; }
async function applyNow() {
  micSeg.sens = settings.mic.sensitivity; othersSeg.sens = settings.listen.sensitivity;
  if (settings.mic.enabled) {
    try { await mic.start('mic:' + settings.mic.device, () => navigator.mediaDevices.getUserMedia(micConstraints(settings.mic.device)), micSeg); status.mic = 'on'; }
    catch (e) { mic.stop(); status.mic = 'error: ' + (e.message || 'couldn’t open that microphone; pick another'); }
  } else { mic.stop(); status.mic = 'off'; }
  const route = appState?.listenRoute || { kind: 'device' };
  if (settings.listen.enabled && (route.kind === 'game' || route.kind === 'waiting')) {
    // Windows: only the game's sound, recorded by My Toolbox's helper and passed in (see 'others:pcm' below)
    others.stop();
    status.listen = route.kind === 'game' ? 'on' : 'waiting for ' + route.exe;
  } else if (settings.listen.enabled && route.kind !== 'loopback' && /^(auto|exe:)/.test(settings.listen.source || '')) {
    others.stop(); status.listen = 'starting'; // My Toolbox is still finding the game
  } else if (settings.listen.enabled) {
    const src = route.kind === 'loopback' ? 'loopback' : settings.listen.source;
    try {
      if (src === 'loopback' && status.loopback) await others.start('loop', () => navigator.mediaDevices.getDisplayMedia({ video: true, audio: true }), othersSeg);
      else if (src && src !== 'loopback') await others.start('dev:' + src, () => navigator.mediaDevices.getUserMedia(rawConstraints(src)), othersSeg);
      else throw new Error('choose where to hear others from');
      status.listen = 'on';
    } catch (e) { others.stop(); status.listen = 'error: ' + (e.message || 'couldn’t open that audio source; pick another in “Hear others from”'); }
  } else { others.stop(); status.listen = 'off'; }
  await refreshDevices();
  sendStatus();
  maybeReload();
  if (settings.performance.models === 'whisper' && !loadedModel) loadWhisper();
}

// "More accurate" uses Whisper small once it has downloaded (the main process fetches it); until then, base.
let loadedDevice = null, loadedModel = null, appState = null;
function wantedModel() {
  const kind = settings.performance.speech === 'cpu' ? 'cpu' : 'gpu';
  return settings.performance.accuracy === 'accurate' && appState?.speechModel?.[kind] ? 'whisper-small' : 'whisper-base';
}
function maybeReload() { if (loadedModel && (loadedDevice !== settings.performance.speech || loadedModel !== wantedModel())) loadWhisper(); }
// Whisper loads the first time a sentence needs it (or at start in "Whisper only"), so with the CPU models it never
// takes video memory unless someone speaks a language they don't cover.
let whisperLoading = null, whisperUsed = 0;
// with the CPU models, Whisper gives its video memory back after 10 minutes nobody needed it
setInterval(async () => {
  if (!settings || settings.performance.models === 'whisper' || !loadedModel || whisperLoading || busy || Date.now() - whisperUsed < 600000) return;
  loadedModel = loadedDevice = null; status.whisper = 'standby'; status.device = null; sendStatus();
  await call({ type: 'unload' }).catch(() => {});
}, 30000);
function loadWhisper() { return (whisperLoading ??= loadWhisperNow().finally(() => { whisperLoading = null; })); }
async function loadWhisperNow() {
  loadedDevice = settings.performance.speech; loadedModel = wantedModel();
  status.whisper = 'loading'; status.model = loadedModel; sendStatus();
  try { const r = await call({ type: 'load', device: loadedDevice, model: loadedModel }); status.whisper = 'ready'; status.device = r.device; }
  catch (e) {
    status.whisper = 'error: ' + e.message;
    if (loadedModel !== 'whisper-base') { loadedModel = null; settings = { ...settings, performance: { ...settings.performance, accuracy: 'fast' } }; return loadWhisperNow(); }
  }
  sendStatus();
}
let lastRoute = '';
tb.onState(s => {
  appState = s; if (!settings) return;
  maybeReload();
  const r = JSON.stringify(s.listenRoute || null);
  if (r !== lastRoute) { lastRoute = r; apply(); }
});

// the game's sound from proccap: 16 kHz stereo 16-bit PCM, cut into the same 64 ms blocks as live capture
let pcmLeft = new Int16Array(0);
tb.onOthersPcm(buf => {
  if (appState?.listenRoute?.kind !== 'game' || !settings?.listen.enabled) return;
  const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  const fresh = new Int16Array(u8.buffer.slice(u8.byteOffset, u8.byteOffset + (u8.byteLength & ~1)));
  const all = new Int16Array(pcmLeft.length + fresh.length); all.set(pcmLeft); all.set(fresh, pcmLeft.length);
  const step = FRAME * 2; let i = 0;
  for (; i + step <= all.length; i += step) {
    const block = new Float32Array(FRAME), L = new Float32Array(FRAME), R = new Float32Array(FRAME); let l = 0, r = 0;
    for (let k = 0; k < FRAME; k++) {
      const a = all[i + 2 * k] / 32768, b = all[i + 2 * k + 1] / 32768;
      L[k] = a; R[k] = b; block[k] = (a + b) * 0.5; l += a * a; r += b * b;
    }
    othersSeg.feed(othersBlock(block, L, R), l, r);
  }
  pcmLeft = all.slice(i);
});

async function refreshDevices() {
  const list = await navigator.mediaDevices.enumerateDevices().catch(() => []);
  status.devices = list.filter(d => d.kind === 'audioinput').map(d => ({ id: d.deviceId, label: d.label || 'Microphone' }));
  status.outputs = list.filter(d => d.kind === 'audiooutput').map(d => ({ id: d.deviceId, label: d.label || 'Speakers' }));
}
navigator.mediaDevices.addEventListener('devicechange', () => refreshDevices().then(sendStatus));

/* ---- Firefox's offline translator (classic worker) ---- */
const mt = new Worker(new URL('./bergamot-worker.js', import.meta.url));
mt.onmessage = ({ data }) => tb.engine.mtDone(data);
tb.onMt(job => mt.postMessage(job));
/* ---- M2M100: offline translation for languages Firefox's doesn't have (module worker) ---- */
const m2mw = new Worker(new URL('./m2m-worker.js', import.meta.url), { type: 'module' });
m2mw.onmessage = ({ data }) => tb.engine.m2mDone(data);
tb.onM2m(job => m2mw.postMessage(job));

setInterval(() => { if (!mic.stream) micSeg.level = 0; if (!others.stream) othersSeg.level = 0; }, 500);
setInterval(() => tb.engine.levels({ mic: micSeg.level, others: othersSeg.level, micTalking: !!micSeg.cur, othersTalking: !!othersSeg.cur, othersPan: othersSeg.pan }), 120);

tb.onSettings(s => { settings = s; apply(); });

// self test: decode a WAV and feed it through the same sentence-cutting path as live audio
tb.onTestAudio(async ({ as, data, realtime, pan, gain = 1, noise = 0 }) => {
  const ac = new AudioContext(), dec = await ac.decodeAudioData(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
  ac.close();
  const stereo = dec.numberOfChannels > 1;
  const off = new OfflineAudioContext(stereo ? 2 : 1, Math.ceil(dec.duration * SR), SR);
  const s = off.createBufferSource(); s.buffer = dec; s.connect(off.destination); s.start();
  const rendered = await off.startRendering();
  const pad = ch => { const p = rendered.getChannelData(ch), a = new Float32Array(p.length + SR * 1.5); a.set(p, SR * 0.3); return a; }; // quiet lead-in and tail
  const cl = pad(0), cr = stereo ? pad(1) : null;
  const all = stereo ? cl.map((v, i) => (v + cr[i]) / 2) : cl;
  if (gain !== 1 || noise) for (let i = 0; i < all.length; i++) all[i] = all[i] * gain + (Math.random() * 2 - 1) * noise; // someone talking quietly, room hiss
  const seg = as === 'mine' ? micSeg : othersSeg;
  for (let i = 0; i + FRAME <= all.length; i += FRAME) {
    if (realtime) await new Promise(r => setTimeout(r, FRAME / SR * 1000)); // as fast as someone really talks
    let b = all.slice(i, i + FRAME);
    if (stereo && seg === othersSeg) b = othersBlock(b, cl.slice(i, i + FRAME), cr.slice(i, i + FRAME));
    let e = 0; if (pan != null) for (const v of b) e += v * v;
    seg.feed(b, pan != null ? e * (1 - pan) ** 2 : -1, pan != null ? e * (1 + pan) ** 2 : -1);
  }
});
(async () => {
  settings = await tb.getSettings();
  appState = (await tb.getState()).state;
  // ask for the mic once so device names are visible in the pickers
  try { (await navigator.mediaDevices.getUserMedia({ audio: true })).getTracks().forEach(t => t.stop()); } catch { /* no mic */ }
  await apply();
  if (settings.performance.models === 'whisper') await loadWhisper();
  else { status.whisper = 'standby'; sendStatus(); }
})();
