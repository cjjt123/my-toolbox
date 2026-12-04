// Offline translation for languages Firefox's translator doesn't have: M2M100 418M (Meta, MIT) through
// Transformers.js, 8-bit weights on the CPU. The model files are downloaded by the main process (m2m.js).
import { pipeline, env } from './vendor/transformers.min.js';

env.allowRemoteModels = false;
env.allowLocalModels = true;
env.localModelPath = new URL('./models/', import.meta.url).href;
env.backends.onnx.wasm.wasmPaths = new URL('./vendor/ort/', import.meta.url).href;

let tr = null, loading = null;
const load = () => (loading ??= pipeline('translation', 'm2m100_418M', { device: 'wasm', dtype: 'q8' })
  .then(p => (tr = p)).catch(e => { loading = null; throw e; }));

// ~700 MB of RAM while loaded: given back after 10 minutes without a sentence for it
let idle = null;
const unload = async () => { const p = loading; tr = null; loading = null; try { await (await p)?.dispose?.(); } catch { /* never loaded */ } };

self.onmessage = async ({ data: m }) => {
  clearTimeout(idle); idle = setTimeout(unload, 10 * 60 * 1000);
  try {
    if (m.type === 'unload') { await unload(); self.postMessage({ id: m.id, ok: true }); return; }
    await load();
    const [out] = await tr(m.text, { src_lang: m.from, tgt_lang: m.to, max_new_tokens: 256 });
    self.postMessage({ id: m.id, ok: true, text: (out?.translation_text || '').trim() });
  } catch (e) { self.postMessage({ id: m.id, error: String(e?.message || e) }); }
};
