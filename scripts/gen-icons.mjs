// Generates Marklet PNG icons (amber rounded square + ink highlighter stroke).
// Pure Node, no external deps: hand-rolled PNG encoder with zlib.
import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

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
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function encodePNG(size, rgba) {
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
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// SDF helpers (anti-aliased via smoothstep on distance)
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const aa = (d) => clamp(0.5 - d, 0, 1); // d<0 inside

function roundedRectDist(x, y, cx, cy, hw, hh, r) {
  const qx = Math.abs(x - cx) - (hw - r);
  const qy = Math.abs(y - cy) - (hh - r);
  const ox = Math.max(qx, 0);
  const oy = Math.max(qy, 0);
  return Math.hypot(ox, oy) + Math.min(Math.max(qx, qy), 0) - r;
}

function segmentDist(px, py, ax, ay, bx, by) {
  const abx = bx - ax, aby = by - ay;
  const t = clamp(((px - ax) * abx + (py - ay) * aby) / (abx * abx + aby * aby), 0, 1);
  return Math.hypot(px - (ax + abx * t), py - (ay + aby * t));
}

function render(size) {
  const buf = Buffer.alloc(size * size * 4);
  const s = size;
  const AMBER = [245, 185, 66];
  const INK = [32, 28, 23];
  for (let y = 0; y < s; y++) {
    for (let x = 0; x < s; x++) {
      const px = x + 0.5, py = y + 0.5;
      // background rounded square
      const bg = roundedRectDist(px, py, s / 2, s / 2, s * 0.48, s * 0.48, s * 0.22);
      const bgA = aa(bg);
      if (bgA <= 0) continue;
      // highlighter stroke: thick diagonal marker swipe + thin quote tick
      const dStroke = segmentDist(px, py, s * 0.26, s * 0.62, s * 0.74, s * 0.44) - s * 0.115;
      const dTick = segmentDist(px, py, s * 0.30, s * 0.30, s * 0.38, s * 0.30) - s * 0.055;
      const inkA = Math.max(aa(dStroke), aa(dTick));
      const r = AMBER[0] * (1 - inkA) + INK[0] * inkA;
      const g = AMBER[1] * (1 - inkA) + INK[1] * inkA;
      const b = AMBER[2] * (1 - inkA) + INK[2] * inkA;
      const i = (y * s + x) * 4;
      buf[i] = Math.round(r);
      buf[i + 1] = Math.round(g);
      buf[i + 2] = Math.round(b);
      buf[i + 3] = Math.round(bgA * 255);
    }
  }
  return encodePNG(s, buf);
}

const dir = resolve(import.meta.dirname, '../static/icons');
mkdirSync(dir, { recursive: true });
for (const size of [16, 32, 48, 128]) {
  writeFileSync(resolve(dir, `icon${size}.png`), render(size));
  console.log(`icon${size}.png written`);
}
