// Generates the PWA icons in client/public (no npm deps; PNG is encoded with node:zlib).
//   node scripts/gen-pwa-icons.mjs
// Design mirrors the in-app .brand-mark: a 135deg accent gradient (#6d5efc -> #c084fc) with a white "S".
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(here, '..', 'public');

const C0 = [0x6d, 0x5e, 0xfc];
const C1 = [0xc0, 0x84, 0xfc];
const RADIUS = 0.3; // same corner ratio as .brand-mark (9px of 30px)
const STROKE = 0.11; // glyph stroke width, in icon units (0..1)
const R = 0.14; // radius of the two S bowls
const TOP = [0.5, 0.36];
const BOT = [0.5, 0.64];

// Centreline of the S as a polyline in unit coordinates (0..1, y down).
function centreline(scale) {
  const pts = [];
  const at = (c, deg) => {
    const t = (deg * Math.PI) / 180;
    return [c[0] + R * Math.cos(t), c[1] + R * Math.sin(t)];
  };
  const N = 120;
  // Upper bowl: from upper-right terminal, over the top and down the left, to the middle.
  for (let i = 0; i <= N; i++) pts.push(at(TOP, -35 + (-235 * i) / N));
  // Lower bowl: from the middle, across the right, to the lower-left terminal.
  for (let i = 0; i <= N; i++) pts.push(at(BOT, -90 + (235 * i) / N));
  return pts.map(([x, y]) => [(x - 0.5) * scale + 0.5, (y - 0.5) * scale + 0.5]);
}

function distToSegments(px, py, pts) {
  let best = Infinity;
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, ay] = pts[i];
    const [bx, by] = pts[i + 1];
    const vx = bx - ax, vy = by - ay;
    const wx = px - ax, wy = py - ay;
    const len2 = vx * vx + vy * vy;
    let t = len2 === 0 ? 0 : (wx * vx + wy * vy) / len2;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const dx = wx - vx * t, dy = wy - vy * t;
    const d = Math.hypot(dx, dy);
    if (d < best) best = d;
  }
  return best;
}

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

// rounded: corner radius ratio (0 = full bleed). glyphScale shrinks the S (maskable safe zone).
function render(size, { rounded, glyphScale }) {
  const pts = centreline(glyphScale);
  const halfPx = (STROKE * glyphScale * size) / 2;
  const h = size / 2;
  const r = rounded ? RADIUS * size : 0;
  const out = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const px = x + 0.5, py = y + 0.5;
      // Signed distance to the (rounded) square, in pixels.
      const qx = Math.abs(px - h) - (h - r), qy = Math.abs(py - h) - (h - r);
      const sd = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
      const bgA = clamp01(0.5 - sd);
      const g = (x + y + 1) / (2 * size); // 135deg gradient parameter
      const bg = [0, 1, 2].map((k) => C0[k] + (C1[k] - C0[k]) * g);
      const d = distToSegments(px / size, py / size, pts) * size;
      const glyphA = clamp01(0.5 - (d - halfPx));
      const col = bg.map((c) => c + (255 - c) * glyphA);
      const o = (y * size + x) * 4;
      out[o] = Math.round(col[0]);
      out[o + 1] = Math.round(col[1]);
      out[o + 2] = Math.round(col[2]);
      out[o + 3] = Math.round(bgA * 255);
    }
  }
  return out;
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function encodePng(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const stride = size * 4;
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (stride + 1)] = 0; // filter: none
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const outputs = [
  ['pwa-icons/icon-192.png', 192, { rounded: true, glyphScale: 1 }],
  ['pwa-icons/icon-512.png', 512, { rounded: true, glyphScale: 1 }],
  // Maskable: full bleed, glyph kept inside the 80% safe zone.
  ['pwa-icons/icon-maskable-512.png', 512, { rounded: false, glyphScale: 0.78 }],
  // iOS masks the home-screen icon itself; a transparent corner would render black, so full bleed.
  ['apple-touch-icon.png', 180, { rounded: false, glyphScale: 0.9 }],
];
for (const [rel, size, opts] of outputs) {
  const file = path.join(publicDir, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, encodePng(size, render(size, opts)));
  console.log('wrote', path.relative(path.join(here, '..'), file), size);
}

// SVG twin of the same geometry (SVG arcs: sweep 0 = counter-clockwise on screen).
const P = (c, deg) => {
  const t = (deg * Math.PI) / 180;
  return [c[0] + R * Math.cos(t), c[1] + R * Math.sin(t)];
};
const n = (v) => +(v * 512).toFixed(2);
const [s1x, s1y] = P(TOP, -35);
const [m1x, m1y] = P(TOP, 90);
const [e2x, e2y] = P(BOT, 145);
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#6d5efc"/>
      <stop offset="1" stop-color="#c084fc"/>
    </linearGradient>
  </defs>
  <rect width="512" height="512" rx="${n(RADIUS)}" fill="url(#g)"/>
  <path d="M${n(s1x)} ${n(s1y)} A${n(R)} ${n(R)} 0 1 0 ${n(m1x)} ${n(m1y)} A${n(R)} ${n(R)} 0 1 1 ${n(e2x)} ${n(e2y)}"
        fill="none" stroke="#ffffff" stroke-width="${n(STROKE)}" stroke-linecap="round"/>
</svg>
`;
fs.writeFileSync(path.join(publicDir, 'icon.svg'), svg);
console.log('wrote client/public/icon.svg');
