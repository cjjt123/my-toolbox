'use strict';
// "Best for each language" speech recognition: CPU models (no video memory), picked per sentence by language.
//   Parakeet TDT 0.6B v3 (NVIDIA, CC-BY-4.0)        25 European languages, English included
//   Parakeet TDT-CTC 0.6B ja (NVIDIA, CC-BY-4.0)    Japanese
//   SenseVoice Small (Alibaba FunASR, model licence) Chinese, Cantonese, Korean
//   Whisper tiny (OpenAI, MIT)                      only to tell which language someone is speaking
// Everything else (and anything whose model is still downloading) falls back to Whisper in the engine window.
// Measured on this PC (2026-11-29): English words wrong 3% (Whisper small 6%, base 8%); Japanese characters wrong
// 6% clean / 12% noisy (Whisper small 26%). The ONNX conversions are k2-fsa's (sherpa-onnx), pinned by revision.
const fs = require('fs');
const path = require('path');
const { utilityProcess } = require('electron');

const HF = 'https://huggingface.co/csukuangfj/';
const MODELS = {
  lid: { repo: 'sherpa-onnx-whisper-tiny', rev: '65176e2deb88badc814a94058666cadccc29b61c', files: ['tiny-encoder.int8.onnx', 'tiny-decoder.int8.onnx'], mb: 103 },
  parakeet: {
    repo: 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8', rev: 'ed5d745623472f97cfc2e6c2916ee248798fc5a8',
    files: ['encoder.int8.onnx', 'decoder.int8.onnx', 'joiner.int8.onnx', 'tokens.txt'], mb: 670,
    langs: ['bg', 'hr', 'cs', 'da', 'nl', 'en', 'et', 'fi', 'fr', 'de', 'el', 'hu', 'it', 'lv', 'lt', 'mt', 'pl', 'pt', 'ro', 'sk', 'sl', 'es', 'sv', 'ru', 'uk'],
  },
  'parakeet-ja': { repo: 'sherpa-onnx-nemo-parakeet-tdt_ctc-0.6b-ja-35000-int8', rev: 'bef18eb066808c90bd0f5df5be685767b0732de8', files: ['model.int8.onnx', 'tokens.txt'], mb: 656, langs: ['ja'] },
  sensevoice: { repo: 'sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17', rev: '2365baeacb507f821a0c8120fcee3d484dba7a07', files: ['model.int8.onnx', 'tokens.txt'], mb: 240, langs: ['zh', 'yue', 'ko'] },
};
const NAMES = { parakeet: 'Parakeet', 'parakeet-ja': 'Parakeet Japanese', sensevoice: 'SenseVoice', lid: 'language detector' };
const modelFor = lang => Object.keys(MODELS).find(id => MODELS[id].langs?.includes(lang)) || null;
const mostCommon = a => { const c = {}; let best = null; for (const x of a) { c[x] = (c[x] || 0) + 1; if (!best || c[x] >= c[best]) best = x; } return best; };
const IDLE_UNLOAD_MS = 10 * 60 * 1000; // a model nobody has needed for 10 minutes gives its RAM back

class Asr {
  constructor(dir, onChange) {
    this.dir = dir; this.onChange = onChange;
    this.jobs = {}; this.progress = {}; this.failed = {};
    this.host = null; this.nextId = 1; this.pending = new Map();
    this.queue = Promise.resolve(); this.lastUsed = {}; this.loaded = {};
    this.recent = { mine: [], others: [] }; // languages of the last longer sentences, per side
    this.switching = { mine: null, others: null }; // a new language heard once, not yet believed
    this.segLang = new Map(); // live-caption sentence -> language, so the detector runs once per sentence
    setInterval(() => this.unloadIdle(), 60000).unref?.();
  }
  root(id) { return path.join(this.dir, id); }
  ready(id) { return MODELS[id].files.every(f => { try { return fs.statSync(path.join(this.root(id), f)).size > 0; } catch { return false; } }); }
  status() {
    const s = {};
    for (const id of Object.keys(MODELS)) s[id] = { ready: this.ready(id), progress: this.progress[id] ?? null, mb: MODELS[id].mb, error: this.failed[id] || null, name: NAMES[id] };
    return s;
  }

  /** Downloads a model in the background if it isn't here yet (never blocks a sentence). */
  ensure(id) {
    if (this.ready(id)) return Promise.resolve();
    this.jobs[id] ??= (async () => {
      const m = MODELS[id], files = m.files.filter(f => { try { return !fs.statSync(path.join(this.root(id), f)).size; } catch { return true; } });
      const total = m.mb * 1e6; let done = 0, last = 0;
      for (const f of files) {
        const out = path.join(this.root(id), f);
        fs.mkdirSync(path.dirname(out), { recursive: true });
        const r = await fetch(`${HF}${m.repo}/resolve/${m.rev}/${f}`);
        if (!r.ok) throw new Error(`speech model download failed (${f}: HTTP ${r.status})`);
        const ws = fs.createWriteStream(out + '.part');
        const reader = r.body.getReader();
        for (;;) {
          const { done: end, value } = await reader.read();
          if (end) break;
          if (!ws.write(value)) await new Promise(res => ws.once('drain', res));
          done += value.length;
          if (Date.now() - last > 400) { last = Date.now(); this.progress[id] = Math.min(0.99, done / total); this.onChange(); }
        }
        await new Promise((res, rej) => ws.end(err => (err ? rej(err) : res())));
        fs.renameSync(out + '.part', out);
      }
      delete this.failed[id];
    })().catch(e => { this.failed[id] = e.message; throw e; })
      .finally(() => { delete this.jobs[id]; delete this.progress[id]; this.onChange(); });
    this.onChange();
    return this.jobs[id];
  }

  /* ---- the utility process ---- */
  startHost() {
    if (this.host) return this.host;
    this.host = utilityProcess.fork(path.join(__dirname, 'asr-host.js'), [], { serviceName: 'My Toolbox speech', execArgv: ['--expose-gc'], stdio: 'ignore' });
    this.host.on('message', m => { const p = this.pending.get(m.id); if (!p) return; this.pending.delete(m.id); m.error ? p.reject(new Error(m.error)) : p.resolve(m); });
    this.host.on('exit', () => { this.host = null; this.loaded = {}; for (const p of this.pending.values()) p.reject(new Error('speech process stopped')); this.pending.clear(); });
    this.loaded = {};
    return this.host;
  }
  call(model, audio) {
    // one job at a time, in order: the CPU models share two threads
    const job = this.queue.then(() => new Promise((resolve, reject) => {
      const id = this.nextId++; this.pending.set(id, { resolve, reject });
      const host = this.startHost(); this.lastUsed[model] = Date.now(); this.loaded[model] = true;
      host.postMessage({ id, model, dir: this.root(model).replace(/\\/g, '/'), audio });
      // stuck (starved of CPU while a game loads, or crashed quietly): restart the speech process, never wait forever
      setTimeout(() => { if (this.pending.has(id)) { try { host.kill(); } catch { /* gone */ } } }, 35000);
    }));
    this.queue = job.catch(() => {});
    return job;
  }
  unloadIdle() {
    if (!this.host) return;
    const now = Date.now();
    for (const id of Object.keys(this.loaded || {})) if (now - (this.lastUsed[id] || 0) > IDLE_UNLOAD_MS) { delete this.loaded[id]; this.host.postMessage({ type: 'unload', model: id }); }
    if (!Object.keys(this.loaded).length) { this.host.kill(); this.host = null; } // nothing loaded: free the process too
  }
  stop() { this.host?.kill(); this.host = null; }

  /**
   * Recognises one sentence. `language` is what you set (undefined = detect it). Returns
   * { text, lang, model, ms } or { fallback: true, lang } when Whisper should do it (language not covered here, or
   * its model is still downloading). `seg` (others' live captions) reuses the language found for that sentence.
   */
  async recognize({ audio, language, seg, source }) {
    const t0 = Date.now();
    let lang = language || (seg != null ? this.segLang.get(seg) : null) || null, doubted = null;
    // under 3 s ("hello", "no") the detector often guesses wrong: use the language of the last few longer sentences
    const recent = this.recent[source] || [];
    if (!lang && audio.length < 16000 * 3 && recent.length) lang = mostCommon(recent);
    if (!lang) {
      if (!this.ready('lid')) { this.ensure('lid').catch(() => {}); return { fallback: true, lang: null }; }
      // the detector only needs the first few seconds
      lang = (await this.call('lid', audio.length > 16000 * 8 ? audio.slice(0, 16000 * 8) : audio)).lang || null;
      // The detector sometimes hears accented or noisy English as Hindi, Arabic, Romanian…, and translating from the
      // wrong language gives nonsense. So a language different from the usual one is only believed once it's heard
      // twice in a row; the first time, the usual language is used.
      const usual = recent.length >= 2 ? mostCommon(recent) : null;
      // Japanese, Chinese and Korean are never what it hears English as: believed straight away
      if (lang && usual && lang !== usual && !SURE.has(lang)) {
        if (this.switching[source] === lang) { this.switching[source] = null; recent.length = 0; } // believed: it's the usual one now
        else { this.switching[source] = lang; doubted = lang; lang = usual; }
      } else if (source in this.switching) this.switching[source] = null;
      if (lang && recent) { // a longer sentence counts twice: it's the surer guess
        recent.push(lang); if (audio.length >= 16000 * 3) recent.push(lang);
        while (recent.length > 8) recent.shift();
      }
      if (seg != null) { this.segLang.set(seg, lang); if (this.segLang.size > 50) this.segLang.delete(this.segLang.keys().next().value); }
    }
    // English was assumed (the sentence was too short to check, or another language was heard only once), but
    // what came out doesn't read as English: someone really spoke another language. Check it, and recognise it again
    // in that language so it gets translated.
    const assumed = !language && lang === 'en' && (doubted || (seg == null || !this.segLang.has(seg)) && audio.length < 16000 * 3);
    const first = await this.run(lang, audio, t0);
    if (!assumed || !first || first.fallback || looksEnglish(first.text)) return first;
    let heard = doubted;
    if (!heard && this.ready('lid')) heard = (await this.call('lid', audio.length > 16000 * 8 ? audio.slice(0, 16000 * 8) : audio)).lang || null;
    if (!heard || heard === 'en') return first;
    if (seg != null) this.segLang.set(seg, heard);
    if (recent) { recent.push(heard); while (recent.length > 8) recent.shift(); }
    if (this.switching[source] === heard) this.switching[source] = null;
    return (await this.run(heard, audio, t0)) || first;
  }
  async run(lang, audio, t0) {
    const model = modelFor(lang);
    if (!model) return { fallback: true, lang };
    if (!this.ready(model)) { this.ensure(model).catch(() => {}); return { fallback: true, lang }; }
    const r = await this.call(model, audio);
    return { text: r.text.trim(), lang: model === 'sensevoice' && r.lang ? r.lang : lang, model, ms: Date.now() - t0 };
  }
  /** Gets the models for languages we already know we'll need (yours, and English for most games) ahead of time. */
  prefetch(langs) {
    const want = new Set(['lid']);
    for (const l of langs) { const m = modelFor(l); if (m) want.add(m); }
    for (const id of want) this.ensure(id).then(() => this.warm(id)).catch(() => {});
  }
  /** Loads a model in the background so the first sentence doesn't wait for it (~5 s for Parakeet). */
  warm(id) {
    if (this.loaded[id]) return;
    this.call(id, new Float32Array(8000)).catch(() => {});
  }
}

// Does this read as English? (some of its words are everyday English words). Used only to catch another language
// that was taken for English.
const EN = new Set(('the a an and or but if so to of in on at for with from by about as is are was were be been am i you he she it we they me him her us them my your his its our their this that these those there here what who how why when where which do does did not no yes can could will would should have has had get got go going just like know think want see come really very okay ok oh yeah hey hi hello please thanks thank sorry right well all some any one two out up down over now then than too also more much my mine yours lets let im dont cant its thats whats youre were theyre gonna wanna good bad nice man guys guy dude bro fine sure wait stop look need make take give tell say said time way thing people back off again still only even because'.split(' ')));
const SURE = new Set(['ja', 'zh', 'yue', 'ko']);
function looksEnglish(text) {
  const words = String(text).toLowerCase().replace(/[’']/g, '').match(/[a-z]+/g) || [];
  const all = String(text).replace(/[\s\d\p{P}\p{S}]/gu, '');
  if (!words.length || words.join('').length < all.length * 0.8) return false; // mostly not Latin letters
  const hits = words.filter(w => EN.has(w)).length;
  return words.length <= 2 ? hits >= 1 || words.length === 1 : hits / words.length >= 0.2;
}

module.exports = { Asr, looksEnglish, MODELS, modelFor, NAMES };
