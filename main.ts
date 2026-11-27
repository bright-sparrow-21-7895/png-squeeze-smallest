// png-squeeze: a lossless PNG re-encoder that squeezes a stored 1280x720 RGBA screenshot
// into as few bytes as it can. For each screenshot it picks the smallest colour representation
// the contest's decoder reads (grey, grey+alpha, palette+tRNS, RGB or RGBA), filters every row
// twice (fixed Paeth, and a per-row minimum-entropy choice over all five PNG filters), deflates
// both streams with zlib at level 9 and keeps the smaller file. Everything is a pure function of
// the input bytes, so two runs write identical files.
//
// Run: node /bot/main.ts with the set at /input/<id>/image.png, answers to /output/<id>/image.png
// (MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR override the mounts outside a container).
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync, inflateSync } from 'node:zlib';

// ---------------------------------------------------------------- PNG writing

const CRC_TABLE = new Int32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[n] = c;
}
function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(data.length + 12);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}
function ihdr(width: number, height: number, colourType: number): Uint8Array {
  const d = new Uint8Array(13);
  const dv = new DataView(d.buffer);
  dv.setUint32(0, width);
  dv.setUint32(4, height);
  d[8] = 8;
  d[9] = colourType;
  return d;
}
const SIG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
function pngOf(chunks: Uint8Array[]): Uint8Array {
  let total = 8;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  out.set(SIG, 0);
  let p = 8;
  for (const c of chunks) {
    out.set(c, p);
    p += c.length;
  }
  return out;
}

// ---------------------------------------------------------------- PNG reading (the input is a
// stored colour-type-6 PNG, but rows are unfiltered properly so any filter byte reads back)

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function decodeRgba(bytes: Uint8Array): { rgba: Uint8Array; width: number; height: number } {
  let width = 0;
  let height = 0;
  let colourType = -1;
  const idat: Uint8Array[] = [];
  let total = 0;
  let pos = 8;
  while (pos + 8 <= bytes.length) {
    const len = new DataView(bytes.buffer, bytes.byteOffset + pos).getUint32(0);
    const type = String.fromCharCode(bytes[pos + 4], bytes[pos + 5], bytes[pos + 6], bytes[pos + 7]);
    const data = bytes.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      const dv = new DataView(bytes.buffer, bytes.byteOffset + pos + 8);
      width = dv.getUint32(0);
      height = dv.getUint32(4);
      colourType = data[9];
      if (data[8] !== 8 || data[12] !== 0) throw new Error('unsupported PNG: bit depth or interlace');
    } else if (type === 'IDAT') {
      idat.push(data);
      total += len;
    } else if (type === 'IEND') break;
    pos += 12 + len;
  }
  if (colourType !== 6) throw new Error(`unsupported PNG: colour type ${colourType}`);
  const joined = new Uint8Array(total);
  let off = 0;
  for (const part of idat) {
    joined.set(part, off);
    off += part.length;
  }
  const raw = inflateSync(joined);
  const rowBytes = width * 4;
  const rgba = new Uint8Array(rowBytes * height);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (rowBytes + 1)];
    const src = y * (rowBytes + 1) + 1;
    const dst = y * rowBytes;
    const up = dst - rowBytes;
    for (let x = 0; x < rowBytes; x++) {
      const v = raw[src + x];
      const a = x >= 4 ? rgba[dst + x - 4] : 0;
      const b = y > 0 ? rgba[up + x] : 0;
      const c = y > 0 && x >= 4 ? rgba[up + x - 4] : 0;
      let pred = 0;
      if (f === 1) pred = a;
      else if (f === 2) pred = b;
      else if (f === 3) pred = (a + b) >> 1;
      else if (f === 4) pred = paeth(a, b, c);
      rgba[dst + x] = (v + pred) & 0xff;
    }
  }
  return { rgba, width, height };
}

// ---------------------------------------------------------------- filtering

// One filtered byte of `rows` at (x, y) under filter f.
function filteredByte(
  rows: Uint8Array, rowBytes: number, x: number, y: number, bpp: number, f: number,
): number {
  const rowOff = y * rowBytes;
  const v = rows[rowOff + x];
  const a = x >= bpp ? rows[rowOff + x - bpp] : 0;
  const b = y > 0 ? rows[rowOff + x - rowBytes] : 0;
  const c = y > 0 && x >= bpp ? rows[rowOff + x - rowBytes - bpp] : 0;
  let pred = 0;
  if (f === 1) pred = a;
  else if (f === 2) pred = b;
  else if (f === 3) pred = (a + b) >> 1;
  else if (f === 4) pred = paeth(a, b, c);
  return (v - pred) & 0xff;
}

// Every row filtered with Paeth.
function filterPaeth(rows: Uint8Array, rowBytes: number, height: number, bpp: number): Uint8Array {
  const out = new Uint8Array((rowBytes + 1) * height);
  for (let y = 0; y < height; y++) {
    const oOff = y * (rowBytes + 1);
    out[oOff] = 4;
    for (let x = 0; x < rowBytes; x++) out[oOff + 1 + x] = filteredByte(rows, rowBytes, x, y, bpp, 4);
  }
  return out;
}

// Every row filtered with whichever of the five filters gives the row's filtered bytes the
// lowest zeroth-order entropy (the cheapest proxy for what deflate will make of the row).
function filterEntropy(rows: Uint8Array, rowBytes: number, height: number, bpp: number): Uint8Array {
  const out = new Uint8Array((rowBytes + 1) * height);
  const cand = new Uint8Array(rowBytes);
  const chosen = new Uint8Array(rowBytes);
  const counts = new Int32Array(256);
  for (let y = 0; y < height; y++) {
    let bestScore = Infinity;
    let bestType = 0;
    for (let f = 0; f <= 4; f++) {
      counts.fill(0);
      for (let x = 0; x < rowBytes; x++) {
        const d = filteredByte(rows, rowBytes, x, y, bpp, f);
        cand[x] = d;
        counts[d]++;
      }
      let score = 0;
      for (let v = 0; v < 256; v++) {
        const c = counts[v];
        if (c) score -= c * Math.log2(c);
      }
      if (score < bestScore) {
        bestScore = score;
        bestType = f;
        chosen.set(cand);
      }
    }
    const oOff = y * (rowBytes + 1);
    out[oOff] = bestType;
    out.set(chosen, oOff + 1);
  }
  return out;
}

// ---------------------------------------------------------------- encoding

function encode(rgba: Uint8Array, width: number, height: number): Uint8Array {
  const npix = width * height;
  // One analysis pass: opacity, greyness, and the colour histogram (capped at 257 colours).
  const colorCount = new Map<number, number>();
  let allOpaque = true;
  let allGrey = true;
  let over256 = false;
  for (let i = 0; i < npix; i++) {
    const o = i * 4;
    const r = rgba[o];
    const g = rgba[o + 1];
    const b = rgba[o + 2];
    const a = rgba[o + 3];
    if (a !== 255) allOpaque = false;
    if (r !== g || g !== b) allGrey = false;
    if (!over256) {
      const key = (r | (g << 8) | (b << 16) | (a << 24)) >>> 0;
      const prev = colorCount.get(key);
      if (prev === undefined) {
        colorCount.set(key, 1);
        if (colorCount.size > 256) over256 = true;
      } else {
        colorCount.set(key, prev + 1);
      }
    }
  }

  // Pick the representation: grey first (a palette's index order destroys the smoothness grey
  // values keep), then palette, then RGB for opaque images, else RGBA.
  let rows: Uint8Array;
  let rowBytes: number;
  let bpp: number;
  let colourType: number;
  let plte: Uint8Array | null = null;
  let trns: Uint8Array | null = null;
  if (allGrey && allOpaque) {
    colourType = 0;
    bpp = 1;
    rowBytes = width;
    rows = new Uint8Array(npix);
    for (let i = 0; i < npix; i++) rows[i] = rgba[i * 4];
  } else if (allGrey) {
    colourType = 4;
    bpp = 2;
    rowBytes = width * 2;
    rows = new Uint8Array(npix * 2);
    for (let i = 0; i < npix; i++) {
      rows[i * 2] = rgba[i * 4];
      rows[i * 2 + 1] = rgba[i * 4 + 3];
    }
  } else if (!over256) {
    colourType = 3;
    bpp = 1;
    rowBytes = width;
    const entries = [...colorCount.entries()].sort((x, y) => y[1] - x[1]);
    const indexOf = new Map<number, number>();
    plte = new Uint8Array(entries.length * 3);
    const alphas = new Uint8Array(entries.length);
    entries.forEach(([key], idx) => {
      indexOf.set(key, idx);
      plte[idx * 3] = key & 0xff;
      plte[idx * 3 + 1] = (key >>> 8) & 0xff;
      plte[idx * 3 + 2] = (key >>> 16) & 0xff;
      alphas[idx] = (key >>> 24) & 0xff;
    });
    let trnsLen = 0;
    for (let i = 0; i < alphas.length; i++) if (alphas[i] !== 255) trnsLen = i + 1;
    if (trnsLen > 0) trns = alphas.slice(0, trnsLen);
    rows = new Uint8Array(npix);
    for (let i = 0; i < npix; i++) {
      const o = i * 4;
      rows[i] = indexOf.get((rgba[o] | (rgba[o + 1] << 8) | (rgba[o + 2] << 16) | (rgba[o + 3] << 24)) >>> 0) as number;
    }
  } else if (allOpaque) {
    colourType = 2;
    bpp = 3;
    rowBytes = width * 3;
    rows = new Uint8Array(npix * 3);
    for (let i = 0; i < npix; i++) {
      rows[i * 3] = rgba[i * 4];
      rows[i * 3 + 1] = rgba[i * 4 + 1];
      rows[i * 3 + 2] = rgba[i * 4 + 2];
    }
  } else {
    colourType = 6;
    bpp = 4;
    rowBytes = width * 4;
    rows = rgba;
  }

  // Two filtered streams, deflated; the smaller PNG wins.
  let best: Uint8Array | null = null;
  for (const filtered of [filterPaeth(rows, rowBytes, height, bpp), filterEntropy(rows, rowBytes, height, bpp)]) {
    const idat = new Uint8Array(deflateSync(filtered, { level: 9 }));
    const chunks = [chunk('IHDR', ihdr(width, height, colourType))];
    if (plte) chunks.push(chunk('PLTE', plte));
    if (trns) chunks.push(chunk('tRNS', trns));
    chunks.push(chunk('IDAT', idat), chunk('IEND', new Uint8Array(0)));
    const png = pngOf(chunks);
    if (best === null || png.length < best.length) best = png;
  }
  return best as Uint8Array;
}

// ---------------------------------------------------------------- driver

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  const { rgba, width, height } = decodeRgba(new Uint8Array(readFileSync(join(I, id, 'image.png'))));
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'image.png'), encode(rgba, width, height));
}
