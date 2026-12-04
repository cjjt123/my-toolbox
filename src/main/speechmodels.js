'use strict';
// The "More accurate" speech option: Whisper small (onnx-community/whisper-small, Apache-2.0), downloaded the first
// time you pick it into userData/speech-models (~300 MB for the GPU, ~250 MB for the CPU). Whisper base ships
// inside the app; small is about 3x bigger, a little slower, and makes clearly fewer mistakes.
const fs = require('fs');
const path = require('path');

const REPO = 'https://huggingface.co/onnx-community/whisper-small/resolve/main/';
const COMMON = ['config.json', 'generation_config.json', 'preprocessor_config.json', 'tokenizer.json', 'tokenizer_config.json',
  'special_tokens_map.json', 'added_tokens.json', 'normalizer.json', 'vocab.json', 'merges.txt'];
const WEIGHTS = {
  gpu: ['onnx/encoder_model_q4.onnx', 'onnx/decoder_model_merged_q4.onnx'],
  cpu: ['onnx/encoder_model_quantized.onnx', 'onnx/decoder_model_merged_quantized.onnx'],
};
const SIZE_MB = { gpu: 300, cpu: 250 };

class SpeechModels {
  constructor(dir, onProgress) { this.dir = dir; this.onProgress = onProgress; this.jobs = {}; }
  root() { return path.join(this.dir, 'whisper-small'); }
  has(f) { try { return fs.statSync(path.join(this.root(), f)).size > 0; } catch { return false; } }
  ready(kind) { return [...COMMON, ...WEIGHTS[kind]].every(f => this.has(f)); }
  status() { return { gpu: this.ready('gpu'), cpu: this.ready('cpu'), sizeMB: SIZE_MB }; }

  /** Downloads Whisper small for 'gpu' or 'cpu' if it isn't here yet. */
  ensure(kind) {
    if (this.ready(kind)) return Promise.resolve();
    this.jobs[kind] ??= (async () => {
      const files = [...COMMON, ...WEIGHTS[kind]].filter(f => !this.has(f));
      let total = 0, done = 0;
      const sizes = await Promise.all(files.map(async f => {
        const r = await fetch(REPO + f, { method: 'HEAD', redirect: 'follow' }).catch(() => null);
        return Number(r?.headers.get('content-length') || 0) || (f.endsWith('.onnx') ? 100e6 : 1e6);
      }));
      total = sizes.reduce((a, b) => a + b, 0);
      for (const f of files) {
        const out = path.join(this.root(), f);
        fs.mkdirSync(path.dirname(out), { recursive: true });
        const r = await fetch(REPO + f);
        if (!r.ok) throw new Error(`speech model download failed (${f}: HTTP ${r.status})`);
        const ws = fs.createWriteStream(out + '.part');
        const reader = r.body.getReader();
        let last = 0;
        for (;;) {
          const { done: end, value } = await reader.read();
          if (end) break;
          if (!ws.write(value)) await new Promise(res => ws.once('drain', res));
          done += value.length;
          if (Date.now() - last > 300) { last = Date.now(); this.onProgress(Math.min(0.99, done / total)); }
        }
        await new Promise((res, rej) => ws.end(err => (err ? rej(err) : res())));
        fs.renameSync(out + '.part', out);
      }
      this.onProgress(1);
    })().finally(() => { delete this.jobs[kind]; });
    return this.jobs[kind];
  }
}

module.exports = { SpeechModels };
