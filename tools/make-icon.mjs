// Draws the My Toolbox icon (two overlapping speech bubbles, blue and green, on a dark tile) and writes
// build/icon.ico (16-256 px) and build/icon.png (also the SteamVR dashboard thumbnail).
//   node tools/make-icon.mjs
import fs from 'fs';
import zlib from 'zlib';

const TILE = { r: 52, fill: [23, 26, 31], edge: [58, 65, 75] };
const rect = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
const bubble = (x0, y0, x1, y1, tailLeft) => {
  const ty = y1, tx = tailLeft ? x0 + 26 : x1 - 26, d = tailLeft ? -1 : 1;
  return [rect(x0, y0, x1, y1), [[tx - 14, ty - 1], [tx + 14, ty - 1], [tx + d * 18, ty + 26]]];
};
const [aBody, aTail] = bubble(44, 56, 170, 136, true);
const [bBody, bTail] = bubble(92, 116, 214, 192, false);
const SHAPES = [
  [rect(112, 140, 192, 150), [12, 40, 30]], [rect(112, 160, 170, 170), [12, 40, 30]], // text lines (front bubble)
  [bBody, [60, 207, 142]], [bTail, [60, 207, 142]],
  [rect(64, 80, 150, 90), [12, 30, 48]], [rect(64, 100, 128, 110), [12, 30, 48]],     // text lines (back bubble)
  [aBody, [79, 179, 255]], [aTail, [79, 179, 255]],
];

function inPoly(x, y, p) {
  let c = false;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    if ((p[i][1] > y) !== (p[j][1] > y) && x < (p[j][0] - p[i][0]) * (y - p[i][1]) / (p[j][1] - p[i][1]) + p[i][0]) c = !c;
  }
  return c;
}
function inRoundRect(x, y, r) {
  const cx = Math.min(Math.max(x, r), 256 - r), cy = Math.min(Math.max(y, r), 256 - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
}
function colorAt(x, y) {
  if (!inRoundRect(x, y, TILE.r)) return null;
  if (!inRoundRect(x - 6, y - 6, TILE.r - 6) || !inRoundRect(x + 6, y + 6, TILE.r - 6)) return TILE.edge;
  for (const [p, col] of SHAPES) if (inPoly(x, y, p)) return col;
  return TILE.fill;
}
function render(size) {
  const ss = 4, px = Buffer.alloc(size * size * 4), k = 256 / size;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (let sy = 0; sy < ss; sy++) for (let sx = 0; sx < ss; sx++) {
      const c = colorAt((x + (sx + 0.5) / ss) * k, (y + (sy + 0.5) / ss) * k);
      if (c) { r += c[0]; g += c[1]; b += c[2]; a++; }
    }
    const o = (y * size + x) * 4, n = ss * ss;
    if (a) { px[o] = r / a; px[o + 1] = g / a; px[o + 2] = b / a; }
    px[o + 3] = Math.round(255 * a / n);
  }
  return png(size, px);
}

const CRC = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
const crc32 = buf => { let c = -1; for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ -1) >>> 0; };
function chunk(type, data) {
  const len = Buffer.alloc(4), body = Buffer.concat([Buffer.from(type), data]), crc = Buffer.alloc(4);
  len.writeUInt32BE(data.length); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function png(size, rgba) {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}
function ico(images) {
  const head = Buffer.alloc(6 + images.length * 16); head.writeUInt16LE(1, 2); head.writeUInt16LE(images.length, 4);
  let off = head.length;
  images.forEach(([size, data], i) => {
    const e = 6 + i * 16;
    head[e] = size >= 256 ? 0 : size; head[e + 1] = size >= 256 ? 0 : size;
    head.writeUInt16LE(1, e + 4); head.writeUInt16LE(32, e + 6); head.writeUInt32LE(data.length, e + 8); head.writeUInt32LE(off, e + 12);
    off += data.length;
  });
  return Buffer.concat([head, ...images.map(i => i[1])]);
}

fs.mkdirSync('build', { recursive: true });
const sizes = [256, 128, 64, 48, 32, 24, 16].map(s => [s, render(s)]);
fs.writeFileSync('build/icon.ico', ico(sizes));
fs.writeFileSync('build/icon.png', sizes[0][1]);
console.log('wrote build/icon.ico and build/icon.png');
