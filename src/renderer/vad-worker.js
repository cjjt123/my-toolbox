// Voice detection for other players: Silero VAD (MIT, ~0.6 MB) on the CPU, ~10 ms per second of audio.
// Hears speech by its shape, not its loudness, so a quiet or far-away player over game sound is still noticed,
// and a loud explosion isn't mistaken for talking. Each 64 ms block (1024 samples) is two 512-sample windows;
// the answer is the higher of the two speech probabilities. Each stream keeps its own memory (h, c).
importScripts('vendor/ort/ort.wasm.min.js');
const BASE = new URL('./', location.href).href;
ort.env.wasm.wasmPaths = BASE + 'vendor/ort/';
ort.env.wasm.numThreads = 1;

let session = null;
const ready = ort.InferenceSession.create(BASE + 'models/silero_vad.onnx', { executionProviders: ['wasm'] }).then(s => { session = s; });
const streams = {};
const zero = () => new ort.Tensor('float32', new Float32Array(128), [2, 1, 64]);

self.onmessage = async ({ data: m }) => {
  try {
    await ready;
    if (m.type === 'reset') { delete streams[m.stream]; return; }
    const st = (streams[m.stream] ??= { h: zero(), c: zero() });
    let p = 0;
    for (let o = 0; o + 512 <= m.block.length; o += 512) {
      const x = m.block.slice(o, o + 512);
      let e = 0; for (let i = 0; i < 512; i++) e += x[i] * x[i];
      // total silence (a game with nothing playing sends zeros) muddles its memory: afterwards it hardly hears quiet
      // voices (25% instead of 85% of their speech). So silence wipes the memory and counts as no one talking.
      if (e < 512 * 1e-8) { st.h = zero(); st.c = zero(); continue; }
      const r = await session.run({ x: new ort.Tensor('float32', x, [1, 512]), h: st.h, c: st.c });
      st.h = r.new_h; st.c = r.new_c; p = Math.max(p, r.prob.data[0]);
    }
    self.postMessage({ id: m.id, p });
  } catch (e) { self.postMessage({ id: m.id, p: null, error: String(e?.message || e) }); }
};
