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
    let lang = language || (seg != null ? this.segLang.get(seg) : null) || null, doubted = null, detected = null;
    // under 3 s ("hello", "no") the detector often guesses wrong: use the language of the last few longer sentences
    const recent = this.recent[source] || [];
    if (!lang && audio.length < 16000 * 3 && recent.length) lang = mostCommon(recent);
    if (!lang) {
      if (!this.ready('lid')) { this.ensure('lid').catch(() => {}); return { fallback: true, lang: null }; }
      // the detector only needs the first few seconds
      lang = detected = (await this.call('lid', audio.length > 16000 * 8 ? audio.slice(0, 16000 * 8) : audio)).lang || null;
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
    // Taken for English (assumed, or the detector said so), but what came out doesn't read as English: someone really
    // spoke another language. Find which (the detector, or the words themselves: Portuguese, Spanish…), and recognise
    // it again in that language so it gets translated.
    const first = await this.run(lang, audio, t0);
    if (language || lang !== 'en' || !first || first.fallback || looksEnglish(first.text)) return first;
    let heard = doubted;
    if (!heard && !detected && this.ready('lid')) heard = (await this.call('lid', audio.length > 16000 * 8 ? audio.slice(0, 16000 * 8) : audio)).lang || null;
    if (!heard || heard === 'en') heard = guessLatin(first.text);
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

// Does this read as English? Counts everyday English words against everyday Portuguese, Spanish, French, German and
// Italian ones and words with letters English doesn't use (ã, ç, é…). Words both sides share (a, no, do, me, to…) don't
// count. Used only to catch another language that was taken for English.
const EN = new Set(('go come the an and or but if of in on at for with from by about is are were be been am i you he she it we they him her us them my your his its our their this that these those there here what who how why when where which does did not yes can could will would should have has had get got going just like know think want see really very okay ok oh yeah hey hi hello please thanks thank sorry right well all some any one two out up down over now then than too also more much mine yours lets im dont cant thats whats youre theyre gonna wanna good bad nice guys guy dude bro fine sure wait stop look need make take give tell said way thing people back off again still only even because'.split(' ')));
// everyday words of the languages most often taken for English (the speech model writes them in their own spelling)
const WORDS = {
  pt: 'o os uma da das dos na nas nos em eu você voce vc isso esse essa aqui ali aí cadê cade mano galera vamos bora tudo bem sim não nao muito pra com sem mas porque obrigado obrigada oi olá tchau jogo mapa arma fome gente ele ela nós eles meu minha seu sua dele dela também tambem agora depois onde quem nada mais tô tá né que é então entao cara vai vou tem tenho fazer sei quer',
  es: 'el la los las es está esta estoy pero por qué sí hola amigo estás gracias aquí allí yo tú usted nosotros muy dónde donde quién quien más vale tengo tienes hay hacer bueno',
  fr: 'je tu il elle nous vous ils est sont pas le les une des du et oui non merci bonjour salut avec pour dans sur ce cette qui quoi suis',
  de: 'ich du er sie wir ihr ist sind nicht und aber ja nein danke hallo mit für auf der ein eine wer wie wo bin hast',
  it: 'io lui lei noi voi è sono ma grazie ciao con per cosa chi dove sei',
};
for (const k of Object.keys(WORDS)) WORDS[k] = new Set(WORDS[k].split(' '));
const OTHER = new Set(Object.values(WORDS).flatMap(w => [...w]));
// letters that point at one language
const LETTERS = { pt: /[ãõ]/, es: /[ñ¿¡]/, de: /[ßäöü]/, fr: /[èùœë]/ };
/** Which of Portuguese, Spanish, French, German, Italian a line most looks like (null: can't tell). */
function guessLatin(text) {
  const t = String(text).toLowerCase(), words = t.match(/\p{L}+/gu) || [];
  let best = null, top = 0, tie = false;
  for (const [lang, set] of Object.entries(WORDS)) {
    const n = words.filter(w => set.has(w)).length + (LETTERS[lang]?.test(t) ? 2 : 0);
    if (n > top) { best = lang; top = n; tie = false; } else if (n === top && n > 0) tie = true;
  }
  return top > 0 && !tie ? best : null;
}
const SURE = new Set(['ja', 'zh', 'yue', 'ko']);
function looksEnglish(text) {
  const t = String(text).toLowerCase().replace(/[’']/g, '');
  const words = t.match(/\p{L}+/gu) || [];
  if (!words.length) return false;
  const letters = words.join(''), latin = (letters.match(/[a-z\u00c0-\u024f]/g) || []).length;
  if (latin < letters.length * 0.8) return false; // mostly not Latin letters (Japanese, Russian…)
  const en = words.filter(w => EN.has(w)).length;
  const other = words.filter(w => OTHER.has(w) || /[^a-z]/.test(w)).length; // a foreign word, or one with ã, ç, é…
  if (words.length <= 2) return other === 0; // "hello" yes, "oi" / "sim" no
  return en > other && en / words.length >= 0.2;
}

module.exports = { Asr, looksEnglish, guessLatin, MODELS, modelFor, NAMES };
