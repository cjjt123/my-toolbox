// Turns the user's "two toolboxes" drawing (line art on black) into an app icon: the black becomes see-through,
// the drawing is cropped, centred on the same dark rounded tile as the other icon, and written as
// build/icons/toolboxes.png (256 px) and build/icons/toolboxes.ico (16-256 px).
//   node tools/make-icon-toolboxes.mjs <drawing.png>
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const sharp = require('sharp');

const src = process.argv[2] || 'build/icons/toolboxes-drawing.png';
const { data, info } = await sharp(src).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
const W = info.width, H = info.height;
// black -> transparent: brightness is the coverage, the colour is un-darkened
let x0 = W, y0 = H, x1 = 0, y1 = 0;
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  const o = (y * W + x) * 4, m = Math.max(data[o], data[o + 1], data[o + 2]);
  const a = m < 12 ? 0 : Math.min(255, Math.round((m - 12) * 255 / 200));
  if (a) { data[o] = Math.min(255, data[o] * 255 / m); data[o + 1] = Math.min(255, data[o + 1] * 255 / m); data[o + 2] = Math.min(255, data[o + 2] * 255 / m);
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  data[o + 3] = a;
}
// thicker lines so the drawing still reads at taskbar sizes: grow each line by r pixels (keeping its colour)
function thicken(r) {
  if (!r) return data;
  const out = Buffer.alloc(data.length);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let best = -1, ba = 0;
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      if (dx * dx + dy * dy > r * r) continue;
      const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
      const a = data[(yy * W + xx) * 4 + 3]; if (a > ba) { ba = a; best = (yy * W + xx) * 4; }
    }
    const o = (y * W + x) * 4; if (best >= 0) { out[o] = data[best]; out[o + 1] = data[best + 1]; out[o + 2] = data[best + 2]; out[o + 3] = ba; }
  }
  return out;
}
const pad = 8, box = { left: Math.max(0, x0 - pad), top: Math.max(0, y0 - pad), width: Math.min(W, x1 + pad) - Math.max(0, x0 - pad), height: Math.min(H, y1 + pad) - Math.max(0, y0 - pad) };
const arts = {};
for (const r of [2, 4, 6]) arts[r] = await sharp(thicken(r), { raw: { width: W, height: H, channels: 4 } }).extract(box).png().toBuffer();

async function render(size) {
  const r = Math.round(size * 52 / 256), inner = Math.round(size * 0.84), art = arts[size >= 128 ? 2 : size >= 48 ? 4 : 6];
  const tile = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><rect x="0" y="0" width="${size}" height="${size}" rx="${r}" fill="#171a1f"/>` +
    `<rect x="${size * 0.012}" y="${size * 0.012}" width="${size * 0.976}" height="${size * 0.976}" rx="${r}" fill="none" stroke="#3a414b" stroke-width="${Math.max(1, size * 0.023)}"/></svg>`);
  const fit = await sharp(art).resize(inner, inner, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer();
  return sharp(tile).composite([{ input: fit, gravity: 'center' }]).png().toBuffer();
}
function ico(images) {
  const head = Buffer.alloc(6 + images.length * 16); head.writeUInt16LE(1, 2); head.writeUInt16LE(images.length, 4);
  let off = head.length;
  images.forEach(([size, buf], i) => {
    const e = 6 + i * 16; head[e] = size >= 256 ? 0 : size; head[e + 1] = size >= 256 ? 0 : size;
    head.writeUInt16LE(1, e + 4); head.writeUInt16LE(32, e + 6); head.writeUInt32LE(buf.length, e + 8); head.writeUInt32LE(off, e + 12); off += buf.length;
  });
  return Buffer.concat([head, ...images.map(i => i[1])]);
}

fs.mkdirSync('build/icons', { recursive: true });
const sizes = await Promise.all([256, 128, 64, 48, 32, 24, 16].map(async s => [s, await render(s)]));
fs.writeFileSync('build/icons/toolboxes.png', sizes[0][1]);
fs.writeFileSync('build/icons/toolboxes.ico', ico(sizes));
console.log('wrote build/icons/toolboxes.png and .ico from', path.basename(src));
