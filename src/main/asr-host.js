'use strict';
// Runs in its own Electron utility process: the CPU speech models (sherpa-onnx), so a long sentence never stalls the
// app. One job at a time; the main process (asr.js) queues them. Models load on first use and are unloaded by asr.js
// when they haven't been used for a while (each Parakeet model holds about 1 GB of RAM while loaded).
const sherpa = require('sherpa-onnx-node');

const loaded = {}; // model id -> recognizer
const THREADS = 2;

function create(id, dir) {
  const p = f => dir + '/' + f;
  const feat = { featConfig: { sampleRate: 16000, featureDim: 80 }, decodingMethod: 'greedy_search' };
  const common = { numThreads: THREADS, provider: 'cpu', debug: 0 };
  if (id === 'lid') return new sherpa.SpokenLanguageIdentification({ whisper: { encoder: p('tiny-encoder.int8.onnx'), decoder: p('tiny-decoder.int8.onnx') }, numThreads: THREADS, debug: 0 });
  if (id === 'parakeet') return new sherpa.OfflineRecognizer({ ...feat, modelConfig: { ...common, transducer: { encoder: p('encoder.int8.onnx'), decoder: p('decoder.int8.onnx'), joiner: p('joiner.int8.onnx') }, tokens: p('tokens.txt'), modelType: 'nemo_transducer' } });
  if (id === 'parakeet-ja') return new sherpa.OfflineRecognizer({ ...feat, modelConfig: { ...common, nemoCtc: { model: p('model.int8.onnx') }, tokens: p('tokens.txt') } });
  if (id === 'sensevoice') return new sherpa.OfflineRecognizer({ ...feat, modelConfig: { ...common, senseVoice: { model: p('model.int8.onnx'), language: 'auto', useInverseTextNormalization: 1 }, tokens: p('tokens.txt') } });
  throw new Error('unknown speech model ' + id);
}
const get = (id, dir) => (loaded[id] ??= create(id, dir));

function run({ model, dir, audio }) {
  const r = get(model, dir);
  const s = r.createStream();
  s.acceptWaveform({ sampleRate: 16000, samples: audio });
  if (model === 'lid') return { lang: r.compute(s) };
  r.decode(s);
  const out = r.getResult(s);
  const lang = (String(out.lang || '').match(/[a-z]{2,3}/) || [])[0] || null; // SenseVoice says which language it heard
  return { text: out.text || '', lang };
}

process.parentPort.on('message', ({ data: m }) => {
  if (m.type === 'unload') { delete loaded[m.model]; global.gc?.(); return; }
  try {
    const t0 = performance.now();
    const r = run(m);
    process.parentPort.postMessage({ id: m.id, ok: true, ms: Math.round(performance.now() - t0), ...r });
  } catch (e) { process.parentPort.postMessage({ id: m.id, error: String(e?.message || e) }); }
});
