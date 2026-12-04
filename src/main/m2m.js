'use strict';
// The offline translator for languages Firefox's doesn't have: M2M100 418M (Meta, MIT licence; ONNX conversion by
// Xenova for Transformers.js), 100 languages, 8-bit weights on the CPU (no VRAM, no internet once downloaded).
// Downloaded once (~640 MB) into userData/mt-models/m2m100_418M the first time a language needs it.
const fs = require('fs');
const path = require('path');

const REV = '9c374f0b7aca709787cea97b047bfbbd1559d177'; // pinned: the files we tested with
const REPO = `https://huggingface.co/Xenova/m2m100_418M/resolve/${REV}/`;
const FILES = ['config.json', 'generation_config.json', 'tokenizer.json', 'tokenizer_config.json', 'special_tokens_map.json',
  'onnx/encoder_model_quantized.onnx', 'onnx/decoder_model_merged_quantized.onnx'];
const MB = 640;
const NAME = 'm2m100_418M';

// M2M100's 100 languages; Whisper's codes that differ are mapped (jw = Javanese, yue = Cantonese -> Chinese)
const LANGS = new Set(('af am ar ast az ba be bg bn br bs ca ceb cs cy da de el en es et fa ff fi fr fy ga gd gl gu ha he hi hr ht hu hy ' +
  'id ig ilo is it ja jv ka kk km kn ko lb lg ln lo lt lv mg mk ml mn mr ms my ne nl no ns oc or pa pl ps pt ro ru sd si sk sl so sq sr ' +
  'ss su sv sw ta th tl tn tr uk ur uz vi wo xh yi yo zh zu').split(' '));
const CODE = { jw: 'jv', yue: 'zh', fil: 'tl', nn: 'no', nb: 'no' };
const code = l => (l ? CODE[l] || l : null);
const supports = (from, to) => LANGS.has(code(from)) && LANGS.has(code(to));

class M2M {
  constructor(dir, onProgress) { this.dir = dir; this.onProgress = onProgress; this.job = null; this.error = null; }
  root() { return path.join(this.dir, NAME); }
  has(f) { try { return fs.statSync(path.join(this.root(), f)).size > 0; } catch { return false; } }
  ready() { return FILES.every(f => this.has(f)); }
  downloading() { return !!this.job; }

  /** Downloads the model if it isn't here yet (in the background; never twice at once). */
  ensure() {
    if (this.ready()) return Promise.resolve();
    this.job ??= (async () => {
      const files = FILES.filter(f => !this.has(f));
      const total = MB * 1e6; let done = 0, last = 0;
      for (const f of files) {
        const out = path.join(this.root(), f);
        fs.mkdirSync(path.dirname(out), { recursive: true });
        const r = await fetch(REPO + f);
        if (!r.ok) throw new Error(`translator download failed (${f}: HTTP ${r.status})`);
        const ws = fs.createWriteStream(out + '.part');
        const reader = r.body.getReader();
        for (;;) {
          const { done: end, value } = await reader.read();
          if (end) break;
          if (!ws.write(value)) await new Promise(res => ws.once('drain', res));
          done += value.length;
          if (Date.now() - last > 400) { last = Date.now(); this.onProgress(Math.min(0.99, done / total)); }
        }
        await new Promise((res, rej) => ws.end(err => (err ? rej(err) : res())));
        fs.renameSync(out + '.part', out);
      }
      this.error = null;
    })().catch(e => { this.error = e.message; throw e; })
      .finally(() => { this.job = null; this.onProgress(1); });
    return this.job;
  }
}

module.exports = { M2M, NAME, supports, code };
