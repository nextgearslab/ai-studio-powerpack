import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const OUT_DIR = path.resolve(process.cwd(), 'public', 'icons');
fs.mkdirSync(OUT_DIR, { recursive: true });

// CRC32 table for valid PNG chunks
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter: None
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }

  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', idat),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

function clamp(v, min = 0, max = 1) {
  return Math.max(min, Math.min(max, v));
}

function blendPixel(rgba, idx, r, g, b, a) {
  const alpha = clamp(a);
  if (alpha <= 0) return;
  const dstA = rgba[idx + 3] / 255;
  const outA = alpha + dstA * (1 - alpha);
  if (outA <= 0) return;
  rgba[idx] = Math.round((r * alpha + rgba[idx] * dstA * (1 - alpha)) / outA);
  rgba[idx + 1] = Math.round((g * alpha + rgba[idx + 1] * dstA * (1 - alpha)) / outA);
  rgba[idx + 2] = Math.round((b * alpha + rgba[idx + 2] * dstA * (1 - alpha)) / outA);
  rgba[idx + 3] = Math.round(outA * 255);
}

function renderIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const pad = size * 0.06;
  const radius = size * 0.24;
  const half = size / 2;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const cx = x + 0.5;
      const cy = y + 0.5;
      const idx = (y * size + x) * 4;

      // Signed distance to rounded square background
      const bx = half - pad - radius;
      const by = half - pad - radius;
      const dx = Math.abs(cx - half) - bx;
      const dy = Math.abs(cy - half) - by;
      const dist = Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - radius;

      const bgAlpha = clamp(0.5 - dist);
      if (bgAlpha > 0) {
        // Subtle blue-slate gradient matching Google AI Studio dark theme
        const t = clamp((cx + cy) / (2 * size));
        const r = Math.round(24 + t * 24);
        const g = Math.round(52 + t * 58);
        const b = Math.round(115 + t * 110);
        blendPixel(rgba, idx, r, g, b, bgAlpha);

        // Subtle inner border ring
        const borderDist = Math.abs(dist + size * 0.03);
        const borderAlpha = clamp(1 - borderDist / Math.max(1, size * 0.025)) * 0.35 * bgAlpha;
        blendPixel(rgba, idx, 138, 180, 248, borderAlpha);
      }

      // Four-point Gemini-inspired spark in the center
      const nx = (cx - half) / (size * 0.34);
      const ny = (cy - half) / (size * 0.34);
      const sparkVal = Math.pow(Math.abs(nx), 0.62) + Math.pow(Math.abs(ny), 0.62);
      const sparkAlpha = clamp((1.0 - sparkVal) * (size * 0.18) + 0.5);
      if (sparkAlpha > 0) {
        const gt = clamp((nx + ny + 2) / 4);
        const sr = Math.round(180 + gt * 75);
        const sg = Math.round(215 + gt * 40);
        const sb = 255;
        blendPixel(rgba, idx, sr, sg, sb, sparkAlpha);
      }
    }
  }

  return encodePng(size, size, rgba);
}

for (const size of [16, 48, 128]) {
  const png = renderIcon(size);
  const outPath = path.join(OUT_DIR, `icon-${size}.png`);
  fs.writeFileSync(outPath, png);
  console.log(`Generated ${outPath} (${size}x${size}, ${png.length} bytes)`);
}
