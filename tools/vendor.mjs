// Copies the speech-recognition runtime into src/renderer/vendor and downloads the Whisper model once into
// src/renderer/models, so the installed app works offline. Whisper (OpenAI, MIT) ONNX export by
// onnx-community (Apache-2.0); transformers.js (Apache-2.0); onnxruntime-web (MIT).
import fs from 'fs';
import path from 'path';

const VENDOR = 'src/renderer/vendor', MODELS = 'src/renderer/models';
fs.mkdirSync(path.join(VENDOR, 'ort'), { recursive: true });
fs.copyFileSync('node_modules/@huggingface/transformers/dist/transformers.min.js', path.join(VENDOR, 'transformers.min.js'));
for (const f of fs.readdirSync('node_modules/onnxruntime-web/dist')) {
  if (/^ort-wasm-simd-threaded(\.asyncify|\.jsep)?\.(mjs|wasm)$/.test(f) || f === 'ort.wasm.min.js') fs.copyFileSync(path.join('node_modules/onnxruntime-web/dist', f), path.join(VENDOR, 'ort', f));
}
// Firefox's offline translator engine (Mozilla bergamot-translator v0.6.0, MPL-2.0): the JS loader comes from
// Firefox's source (vendor/bergamot), the WebAssembly from Mozilla's Remote Settings (same file Firefox uses).
{
  const dir = path.join(VENDOR, 'bergamot'), wasmOut = path.join(dir, 'bergamot-translator.wasm');
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync('vendor/bergamot/bergamot-translator.js', path.join(dir, 'bergamot-translator.js'));
  if (!fs.existsSync(wasmOut)) {
    const recs = (await (await fetch('https://firefox.settings.services.mozilla.com/v1/buckets/main/collections/translations-wasm/records')).json()).data;
    const rec = recs.find(r => r.name === 'bergamot-translator' && r.release === 'v0.6.0');
    if (!rec) throw new Error('bergamot-translator v0.6.0 is no longer listed by Mozilla');
    const buf = Buffer.from(await (await fetch('https://firefox-settings-attachments.cdn.mozilla.net/' + rec.attachment.location)).arrayBuffer());
    const { createHash } = await import('crypto');
    if (createHash('sha256').update(buf).digest('hex') !== rec.attachment.hash) throw new Error('bergamot wasm hash mismatch');
    fs.writeFileSync(wasmOut, buf);
    console.log('downloaded bergamot-translator.wasm ' + (buf.length / 1e6).toFixed(1) + ' MB');
  }
}

const MODEL = { id: 'onnx-community/whisper-base', dir: 'whisper-base', files: [
  'config.json', 'generation_config.json', 'preprocessor_config.json', 'tokenizer.json', 'tokenizer_config.json',
  'special_tokens_map.json', 'added_tokens.json', 'normalizer.json', 'vocab.json', 'merges.txt',
  'onnx/encoder_model_q4.onnx', 'onnx/decoder_model_merged_q4.onnx',               // GPU (WebGPU)
  'onnx/encoder_model_quantized.onnx', 'onnx/decoder_model_merged_quantized.onnx', // CPU (8-bit)
] };
for (const f of MODEL.files) {
  const out = path.join(MODELS, MODEL.dir, f);
  if (fs.existsSync(out) && fs.statSync(out).size > 0) continue;
  fs.mkdirSync(path.dirname(out), { recursive: true });
  process.stdout.write(`downloading ${MODEL.dir}/${f} ... `);
  const r = await fetch(`https://huggingface.co/${MODEL.id}/resolve/main/${f}`);
  if (!r.ok) throw new Error(`${f}: HTTP ${r.status}`);
  const buf = Buffer.from(await r.arrayBuffer());
  fs.writeFileSync(out + '.part', buf); fs.renameSync(out + '.part', out);
  console.log((buf.length / 1e6).toFixed(1) + ' MB');
}
// voice detection for other players: Silero VAD (MIT), as packaged by k2-fsa sherpa-onnx, checked by its SHA-256
{
  const out = path.join(MODELS, 'silero_vad.onnx'), SHA = '9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6';
  const { createHash } = await import('crypto');
  const ok = () => fs.existsSync(out) && createHash('sha256').update(fs.readFileSync(out)).digest('hex') === SHA;
  if (!ok()) {
    const buf = Buffer.from(await (await fetch('https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx')).arrayBuffer());
    if (createHash('sha256').update(buf).digest('hex') !== SHA) throw new Error('silero_vad.onnx hash mismatch');
    fs.writeFileSync(out, buf);
  }
}
console.log('vendor ready');

// proccap.exe: records one program's sound (Windows process loopback). Compiled from native/proccap with the
// C# compiler that ships with Windows (.NET Framework 4), so no extra toolchain is needed.
if (process.platform === 'win32') {
  const { execFileSync } = await import('child_process');
  const csc = path.join(process.env.WINDIR || 'C:\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  fs.mkdirSync('vendor/proccap', { recursive: true });
  execFileSync(csc, ['-nologo', '-optimize', '-unsafe', '-platform:x64', '-target:exe', '-out:' + path.resolve('vendor/proccap/proccap.exe'), path.resolve('native/proccap/proccap.cs')], { stdio: 'inherit' });
}
