'use strict';
// Translators. Online ones use no VRAM at all; the local one (Ollama) runs on your GPU.
//   deepl    – DeepL API Free key (500,000 characters a month, best quality)
//   google   – Google Cloud Translation key (500,000 characters a month free)
//   firefox  – Mozilla's offline translator (Bergamot) on the CPU; models ~25–60 MB per language, downloaded once
//   ollama   – a model on your own GPU (translategemma:4b ≈ 2.9 GB VRAM, qwen3:1.7b ≈ 1.4 GB)
const { languageName } = require('./languages');

const ENGINES = {
  firefox: { label: 'Offline – Firefox translator (CPU, no limits)', online: false, cpu: true },
  deepl: { label: 'Online – DeepL (free API key)', online: true, needsKey: true },
  google: { label: 'Online – Google Cloud (API key)', online: true, needsKey: true },
  ollama: { label: 'On my GPU – Ollama', online: false },
};

class QuotaError extends Error {}

async function listModels(url) {
  try {
    const r = await fetch(url + '/api/tags', { signal: AbortSignal.timeout(3000) });
    const j = await r.json();
    const models = j.models || [];
    return { ok: true, models: models.map(m => m.name), sizes: Object.fromEntries(models.map(m => [m.name, m.size])) };
  } catch { return { ok: false, models: [], sizes: {}, error: 'Ollama isn’t running at ' + url }; }
}

const decodeEntities = s => s.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n)).replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

// DeepL language codes
const DEEPL_TARGET = { en: 'EN-US', pt: 'PT-BR', zh: 'ZH-HANS', no: 'NB' };
const DEEPL_LANGS = new Set('ar bg cs da de el en es et fi fr hu id it ja ko lt lv nb nl no pl pt ro ru sk sl sv tr uk zh'.split(' '));
async function deepl(text, from, to, key) {
  if (!key) throw new Error('Add your DeepL API key first');
  if (!DEEPL_LANGS.has(to)) throw new Error('DeepL doesn’t translate into ' + to);
  const host = key.endsWith(':fx') ? 'api-free.deepl.com' : 'api.deepl.com';
  const body = { text: [text], target_lang: DEEPL_TARGET[to] || to.toUpperCase() };
  if (from && DEEPL_LANGS.has(from)) body.source_lang = (from === 'no' ? 'NB' : from).toUpperCase();
  const r = await fetch(`https://${host}/v2/translate`, {
    method: 'POST', headers: { authorization: 'DeepL-Auth-Key ' + key, 'content-type': 'application/json' }, body: JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
  if (r.status === 456) throw new QuotaError('Your DeepL free characters for this month are used up');
  if (r.status === 403) throw new Error('DeepL didn’t accept that API key');
  if (!r.ok) throw new Error('DeepL: ' + r.status);
  return (await r.json()).translations[0].text;
}

const GOOGLE_CODE = { zh: 'zh-CN', he: 'iw' };
async function google(text, from, to, key) {
  if (!key) throw new Error('Add your Google Cloud API key first');
  const body = { q: text, target: GOOGLE_CODE[to] || to, format: 'text' };
  if (from) body.source = GOOGLE_CODE[from] || from;
  const r = await fetch('https://translation.googleapis.com/language/translate/v2?key=' + encodeURIComponent(key), {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(10000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('Google: ' + (j.error?.message || r.status));
  return decodeEntities(j.data.translations[0].translatedText);
}

async function ollama(text, from, to, cfg) {
  const target = languageName(to), source = from ? languageName(from) : null;
  const gemma = /translategemma/i.test(cfg.model);
  const messages = gemma ? [{ role: 'user', content:
    `You are a professional ${source || 'multilingual'} ${from ? `(${from}) ` : ''}to ${target} (${to}) translator. Your goal is to accurately convey the meaning and nuances of the original ${source || ''} text while adhering to ${target} grammar, vocabulary, and cultural sensitivities.\n` +
    `Produce only the ${target} translation, without any additional explanations or commentary. Please translate the following ${source || ''} text into ${target}:\n\n\n${text}` }]
    : [{ role: 'system', content: `You are a live interpreter for casual voice chat in VR. Translate the user's message into ${target}. ` +
        'Translate idioms and slang by what they mean, not word for word ("sounds good" means agreeing, "sick" means cool). Keep names unchanged. Reply with only the translation.' },
      { role: 'user', content: text }];
  const body = { model: cfg.model, stream: false, keep_alive: '10m', messages, options: { temperature: 0.1, num_ctx: 1024 } };
  if (/qwen3/i.test(cfg.model)) body.think = false;
  const r = await fetch(cfg.url + '/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(120000) });
  if (!r.ok) throw new Error(`Ollama: ${r.status} ${(await r.text()).slice(0, 200)}`);
  return ((await r.json()).message?.content || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
}

/** Frees the GPU memory an Ollama model holds (when you switch to an online translator). */
async function unloadOllama(cfg) {
  try { await fetch(cfg.url + '/api/generate', { method: 'POST', body: JSON.stringify({ model: cfg.model, keep_alive: 0 }), signal: AbortSignal.timeout(3000) }); } catch { /* not running */ }
}

/**
 * @param {string} text
 * @param {string|null} from  language Whisper heard (null = unknown)
 * @param {string} to         target language code
 * @param {object} cfg        settings.translator plus decrypted keys
 */
async function translate(text, from, to, cfg) {
  if (from && from === to) return text; // already in that language: no request, no quota used
  let out;
  switch (cfg.engine) {
    case 'deepl': out = await deepl(text, from, to, cfg.deeplKey); break;
    case 'google': out = await google(text, from, to, cfg.googleKey); break;
    case 'ollama': out = await ollama(text, from, to, cfg); break;
    case 'firefox': out = await cfg.firefox(text, from, to); break;
    default: throw new Error('unknown translator: ' + cfg.engine);
  }
  return (out || '').trim() || text;
}

module.exports = { translate, listModels, unloadOllama, ENGINES, QuotaError };
