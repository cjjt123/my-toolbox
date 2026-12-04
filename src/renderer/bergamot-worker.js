// Firefox's offline translator (Mozilla Bergamot / Marian, MPL-2.0) on the CPU: no VRAM, no internet once a
// language is downloaded. Set up the same way Firefox's own translations worker does.
importScripts('vendor/bergamot/bergamot-translator.js');
const BASE = new URL('./', location.href).href;
const ALIGN = { model: 256, lex: 64, vocab: 64, qualityModel: 64, srcvocab: 64, trgvocab: 64 };

let bergamot = null, service = null;
const models = new Map(); // "en-ja" -> TranslationModel

function init() {
  if (bergamot) return bergamot;
  bergamot = (async () => {
    const wasmBinary = await (await fetch(BASE + 'vendor/bergamot/bergamot-translator.wasm')).arrayBuffer();
    const b = await new Promise((resolve, reject) => {
      const m = loadBergamot({
        INITIAL_MEMORY: 234_291_200, wasmBinary, print: () => {},
        onAbort: () => reject(new Error('the translation engine failed to load')),
        onRuntimeInitialized: async () => { await Promise.resolve(); resolve(m); },
      });
    });
    service = new b.BlockingService({ cacheSize: 0 });
    return b;
  })();
  return bergamot;
}

function config(gemm8) {
  const c = { 'beam-size': '1', normalize: '1.0', 'word-penalty': '0', 'max-length-break': '128', 'mini-batch-words': '1024',
    workspace: '128', 'max-length-factor': '2.0', 'skip-cost': 'true', 'cpu-threads': '0', quiet: 'true', 'quiet-translation': 'true',
    'gemm-precision': gemm8 ? 'int8shiftAll' : 'int8shiftAlphaAll', alignment: 'soft' };
  const indent = '            ';
  return '\n' + Object.entries(c).map(([k, v]) => `${indent}${k}: ${v}\n`).join('') + indent;
}

async function model(b, leg) {
  const key = leg.from + '-' + leg.to;
  if (models.has(key)) return models.get(key);
  const mem = {};
  for (const [type, name] of Object.entries(leg.files)) {
    if (!ALIGN[type]) continue;
    const buf = await (await fetch(BASE + 'fxmodels/' + key + '/' + name)).arrayBuffer();
    const am = new b.AlignedMemory(buf.byteLength, ALIGN[type]);
    am.getByteArrayView().set(new Uint8Array(buf));
    mem[type] = am;
  }
  const vocab = new b.AlignedMemoryList();
  if (mem.vocab) vocab.push_back(mem.vocab); else { vocab.push_back(mem.srcvocab); vocab.push_back(mem.trgvocab); }
  const m = new b.TranslationModel(leg.from, leg.to, config(leg.files.gemm8), mem.model, mem.lex ?? null, vocab, null);
  models.set(key, m);
  return m;
}

self.onmessage = async ({ data: m }) => {
  try {
    const b = await init();
    if (m.type === 'load') { self.postMessage({ id: m.id, ok: true }); return; }
    const ms = [];
    for (const leg of m.legs) ms.push(await model(b, leg));
    const t0 = performance.now();
    const msgs = new b.VectorString(), opts = new b.VectorResponseOptions();
    msgs.push_back(m.text);
    opts.push_back({ qualityScores: false, alignment: false, html: false });
    let res;
    try {
      res = ms.length === 1 ? service.translate(ms[0], msgs, opts) : service.translateViaPivoting(ms[0], ms[1], msgs, opts);
      const text = res.get(0).getTranslatedText();
      self.postMessage({ id: m.id, ok: true, text, ms: Math.round(performance.now() - t0) });
    } finally { msgs.delete(); opts.delete(); res?.delete(); }
  } catch (e) { self.postMessage({ id: m.id, error: String(e?.message || e) }); }
};
