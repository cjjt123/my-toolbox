'use strict';
// Firefox's offline translator (Mozilla's Bergamot engine, MPL-2.0): the language models come from Mozilla's
// Remote Settings service, the same place Firefox downloads them from. Each direction (e.g. en→ja) is
// ~35–70 MB, downloaded once into <userData>/firefox-models, checked against Mozilla's SHA-256 and unpacked.
// Language pairs go to or from English; other pairs use English as a bridge (es→en→ja).
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');

const RS = 'https://firefox.settings.services.mozilla.com/v1';
const COLLECTION = RS + '/buckets/main/collections/translations-models-v2/records';
const MAJOR = '3.'; // model generation that goes with the bundled engine (bergamot-translator v0.6.0)
const CODE = { zh: 'zh-Hans', no: 'nb' }; // our codes -> Mozilla's

const sha256 = buf => crypto.createHash('sha256').update(buf).digest('hex');
const newer = (a, b) => { const pa = a.split('.').map(Number), pb = b.split('.').map(Number); for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0); return false; };
// desktop builds: skip records meant only for Android or for test channels
const forDesktop = f => !f || (/!=\s*'Android'/.test(f) && !/channel/.test(f));

class FirefoxModels {
  constructor(dir, onProgress) { this.dir = dir; this.onProgress = onProgress; this.records = null; this.busy = new Map(); }

  async loadRecords() {
    if (this.records) return this.records;
    const cache = path.join(this.dir, 'records.json');
    try {
      const r = await fetch(COLLECTION, { signal: AbortSignal.timeout(15000) });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      this.records = (await r.json()).data;
      await fsp.mkdir(this.dir, { recursive: true });
      await fsp.writeFile(cache, JSON.stringify(this.records));
    } catch (e) { // offline: use the list from last time
      try { this.records = JSON.parse(await fsp.readFile(cache, 'utf8')); } catch { throw new Error('Can’t reach Mozilla to get the language list (' + e.message + ')'); }
    }
    return this.records;
  }

  /** Files for one direction, e.g. ('en', 'ja'), or null if Mozilla has no model for it. */
  async pick(src, trg) {
    const recs = (await this.loadRecords()).filter(r => r.sourceLanguage === src && r.targetLanguage === trg
      && r.version.startsWith(MAJOR) && !/a\d*$/.test(r.version) && forDesktop(r.filter_expression));
    const models = recs.filter(r => r.fileType === 'model');
    if (!models.length) return null;
    const best = models.reduce((a, b) => (newer(b.version, a.version) ? b : a));
    return recs.filter(r => r.version === best.version && r.architecture === best.architecture);
  }

  /** The directions needed for from→to: one if English is on either side, else two through English. */
  async route(from, to) {
    const f = CODE[from] || from, t = CODE[to] || to;
    if (f === t) return [];
    const legs = f === 'en' || t === 'en' ? [[f, t]] : [[f, 'en'], ['en', t]];
    for (const [a, b] of legs) if (!(await this.pick(a, b))) return null;
    return legs;
  }

  pairDir(a, b) { return path.join(this.dir, a + '-' + b); }
  async ready(a, b) {
    try { return JSON.parse(await fsp.readFile(path.join(this.pairDir(a, b), 'files.json'), 'utf8')); } catch { return null; }
  }

  /** Downloads one direction (once). Returns { fileType: fileName, ..., gemm8: bool }. */
  ensure(a, b) {
    const key = a + '-' + b;
    if (this.busy.has(key)) return this.busy.get(key);
    const job = (async () => {
      const have = await this.ready(a, b);
      if (have) return have;
      const recs = await this.pick(a, b);
      if (!recs) throw new Error(`Mozilla has no ${a}→${b} model`);
      const dir = this.pairDir(a, b);
      await fsp.mkdir(dir, { recursive: true });
      const total = recs.reduce((n, r) => n + r.attachment.size, 0);
      let done = 0;
      const files = {};
      for (const r of recs) {
        const url = 'https://firefox-settings-attachments.cdn.mozilla.net/' + r.attachment.location;
        const res = await fetch(url);
        if (!res.ok) throw new Error(`model download failed (HTTP ${res.status})`);
        const chunks = [];
        for await (const c of res.body) { chunks.push(c); done += c.length; this.onProgress(key, done / total); }
        let buf = Buffer.concat(chunks);
        if (sha256(buf) !== r.attachment.hash) throw new Error('model download was damaged; try again');
        if (/zst/.test(r.attachment.mimetype) || r.attachment.filename.endsWith('.zst')) buf = zlib.zstdDecompressSync(buf);
        if (r.decompressedHash && sha256(buf) !== r.decompressedHash) throw new Error('model unpacked wrongly; try again');
        await fsp.writeFile(path.join(dir, r.name), buf);
        files[r.fileType] = r.name;
      }
      files.gemm8 = /intgemm8\.bin$/.test(files.model);
      await fsp.writeFile(path.join(dir, 'files.json'), JSON.stringify(files));
      this.onProgress(key, 1);
      return files;
    })().finally(() => this.busy.delete(key));
    this.busy.set(key, job);
    return job;
  }

  /** Total download size (MB) still needed for from→to, or null if unsupported. */
  async missingMB(from, to) {
    const legs = await this.route(from, to);
    if (!legs) return null;
    let mb = 0;
    for (const [a, b] of legs) if (!(await this.ready(a, b))) mb += (await this.pick(a, b)).reduce((n, r) => n + r.attachment.size, 0) / 1e6;
    return Math.round(mb);
  }
}

module.exports = { FirefoxModels, CODE };
