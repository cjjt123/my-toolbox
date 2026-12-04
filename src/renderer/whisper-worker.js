// Whisper speech recognition: whisper-base (bundled, fast) or whisper-small (downloaded, more accurate). GPU (WebGPU) or CPU, chosen by the VRAM budget setting.
// Calls the model directly so we get the language it heard as well as the text.
import { pipeline, env } from './vendor/transformers.min.js';

env.allowRemoteModels = false;
env.allowLocalModels = true;
env.localModelPath = new URL('./models/', import.meta.url).href;
env.backends.onnx.wasm.wasmPaths = new URL('./vendor/ort/', import.meta.url).href;

// gpu: smallest weights that still run fast on WebGPU; cpu: 8-bit weights, no VRAM at all
const DTYPES = {
  gpu: { encoder_model: 'q4', decoder_model_merged: 'q4' },
  cpu: { encoder_model: 'q8', decoder_model_merged: 'q8' },
};
let asr = null, loadedFor = null, device = null;

async function load(want = 'gpu', model = 'whisper-base') {
  const key = want + ':' + model;
  if (asr && loadedFor === key) return asr;
  if (asr) { await asr.dispose?.(); asr = null; }
  const tries = want === 'gpu' && navigator.gpu ? [['webgpu', 'gpu'], ['wasm', 'cpu']] : [['wasm', 'cpu']];
  let lastErr;
  for (const [d, kind] of tries) {
    try {
      asr = await pipeline('automatic-speech-recognition', model, { device: d, dtype: DTYPES[kind] });
      device = d; loadedFor = key;
      await run(new Float32Array(16000), 'en', 'transcribe'); // warm-up
      return asr;
    } catch (e) { lastErr = e; asr = null; }
  }
  throw lastErr;
}

async function run(audio, language, task) {
  const feats = await asr.processor(audio);
  let out;
  try {
    out = await asr.model.generate({
      inputs: feats.input_features, task, max_new_tokens: 160,
      ...(language ? { language } : {}),
    });
  } finally { feats.input_features?.dispose?.(); }
  const seq = out.sequences || out;
  const ids = seq.tolist()[0];
  seq.dispose?.();
  const raw = asr.tokenizer.decode(ids, { skip_special_tokens: false });
  const lang = (raw.match(/<\|([a-z]{2,3}|haw|yue)\|>/) || [])[1] || language || null;
  return { text: asr.tokenizer.decode(ids, { skip_special_tokens: true }).trim(), lang };
}

self.onmessage = async ({ data: m }) => {
  try {
    if (m.type === 'unload') { await asr?.dispose?.(); asr = null; loadedFor = null; self.postMessage({ id: m.id, ok: true }); return; }
    if (m.type === 'load') { await load(m.device, m.model); self.postMessage({ id: m.id, ok: true, device }); return; }
    if (m.type === 'run') {
      await load(m.device, m.model);
      const r = await run(m.audio, m.language, m.task || 'transcribe');
      self.postMessage({ id: m.id, ok: true, ...r, device });
    }
  } catch (e) { self.postMessage({ id: m.id, error: String(e?.message || e) }); }
};
