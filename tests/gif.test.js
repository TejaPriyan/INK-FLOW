import test from 'node:test';
import assert from 'node:assert/strict';
import { medianCut, makeQuantizer, GifEncoder } from '../src/core/gif.js';
import { mulberry32 } from '../src/core/noise.js';

/** Independent GIF decoder (just enough for our files): returns composed index frames + delays. */
function decodeGif(bytes) {
  let p = 6;
  const u16 = () => { const v = bytes[p] | (bytes[p + 1] << 8); p += 2; return v; };
  const width = u16();
  const height = u16();
  const packed = bytes[p++];
  p += 2;
  const palette = bytes.slice(p, p + 3 * (2 << (packed & 7)));
  p += palette.length;
  const frames = [];
  const delays = [];
  let canvas = new Uint8Array(width * height);
  let transparent = -1;
  let loop = null;
  while (bytes[p] !== 0x3b) {
    const block = bytes[p++];
    if (block === 0x21) {
      const label = bytes[p++];
      if (label === 0xf9) {
        p++; // size
        const flags = bytes[p++];
        delays.push(u16());
        transparent = flags & 1 ? bytes[p] : -1;
        p += 2;
      } else if (label === 0xff) {
        const size = bytes[p++];
        const id = String.fromCharCode(...bytes.slice(p, p + size));
        p += size;
        if (id === 'NETSCAPE2.0') loop = bytes[p + 2] | (bytes[p + 3] << 8); // after the size and sub-block id bytes
        while (bytes[p] !== 0) p += bytes[p] + 1;
        p++;
      }
    } else if (block === 0x2c) {
      const x0 = u16(), y0 = u16(), w = u16(), h = u16();
      p++; // packed (no local table, not interlaced)
      const minCode = bytes[p++];
      const data = [];
      while (bytes[p] !== 0) { for (let i = 1; i <= bytes[p]; i++) data.push(bytes[p + i]); p += bytes[p] + 1; }
      p++;
      const pixels = lzwDecode(data, minCode, w * h);
      canvas = Uint8Array.from(canvas);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const v = pixels[y * w + x];
        if (v !== transparent) canvas[(y0 + y) * width + x0 + x] = v;
      }
      frames.push(canvas);
    }
  }
  return { width, height, palette, frames, delays, loop };
}

function lzwDecode(data, minCode, count) {
  const clear = 1 << minCode;
  const eoi = clear + 1;
  let size = minCode + 1;
  let dict = [];
  const reset = () => { dict = []; for (let i = 0; i < clear; i++) dict.push([i]); dict.push(null, null); size = minCode + 1; };
  reset();
  const out = [];
  let bit = 0;
  let prev = null;
  const read = () => { let v = 0; for (let i = 0; i < size; i++) { v |= ((data[(bit + i) >> 3] >> ((bit + i) & 7)) & 1) << i; } bit += size; return v; };
  while (out.length < count) {
    const code = read();
    if (code === clear) { reset(); prev = null; continue; }
    if (code === eoi) break;
    let entry;
    if (code < dict.length) entry = dict[code];
    else if (prev) entry = [...prev, prev[0]];
    else throw new Error('bad LZW stream');
    out.push(...entry);
    if (prev && dict.length < 4096) dict.push([...prev, entry[0]]);
    prev = entry;
    if (dict.length === 1 << size && size < 12) size++;
  }
  return out;
}

function makePalette(n, seed = 1) {
  const rand = mulberry32(seed);
  const p = new Uint8Array(n * 3);
  for (let i = 0; i < p.length; i++) p[i] = Math.floor(rand() * 256);
  return p;
}

test('LZW round-trips every kind of pixel pattern, including table resets and size boundaries', () => {
  const rand = mulberry32(3);
  const patterns = {
    flat: new Uint8Array(5000).fill(7),
    noise: Uint8Array.from({ length: 30000 }, () => Math.floor(rand() * 250)),
    stripes: Uint8Array.from({ length: 20000 }, (_, i) => (i >> 3) % 17),
    gradient: Uint8Array.from({ length: 70000 }, (_, i) => (i * 7 + (i >> 8)) % 251),
    single: Uint8Array.of(42),
    two: Uint8Array.of(1, 2),
    runs: Uint8Array.from({ length: 40000 }, (_, i) => (Math.floor(i / 97) % 5 === 0 ? 3 : (i * 13) % 200)),
  };
  for (const [name, pixels] of Object.entries(patterns)) {
    const w = pixels.length >= 4 ? Math.min(pixels.length, 100) : pixels.length;
    const h = Math.floor(pixels.length / w);
    const frame = pixels.slice(0, w * h);
    const enc = new GifEncoder({ width: w, height: h, palette: makePalette(250) });
    enc.addFrame(frame, 5);
    const gif = decodeGif(enc.finish());
    assert.deepEqual(Array.from(gif.frames[0]), Array.from(frame), `pattern "${name}" decodes exactly`);
  }
});

test('frame differencing: only changed pixels are stored and the composed frames are exact', () => {
  const w = 64;
  const h = 48;
  const frames = [];
  for (let f = 0; f < 6; f++) {
    const px = new Uint8Array(w * h).fill(10);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (x < f * 10) px[y * w + x] = 20 + (y % 7);
    if (f === 3) frames.push(frames[2].slice()); // an identical frame
    else frames.push(px);
  }
  const enc = new GifEncoder({ width: w, height: h, palette: makePalette(40), loop: 0 });
  frames.forEach((px, i) => enc.addFrame(px, 10 + i));
  const bytes = enc.finish();
  const gif = decodeGif(bytes);
  assert.equal(gif.width, w);
  assert.equal(gif.height, h);
  assert.equal(gif.loop, 0);
  assert.equal(gif.frames.length, 5, 'the duplicate frame is merged into the previous one');
  const expected = [0, 1, 2, 4, 5].map((i) => frames[i]);
  gif.frames.forEach((fr, i) => assert.deepEqual(Array.from(fr), Array.from(expected[i]), `frame ${i}`));
  assert.equal(gif.delays[2], 12 + 13, 'the merged frame shows for both delays');
  // differencing pays off: five frames cost far less than five full frames
  const full = new GifEncoder({ width: w, height: h, palette: makePalette(40) });
  full.addFrame(frames[5], 10);
  assert.ok(bytes.length < full.finish().length * 5);
  assert.deepEqual(Array.from(bytes.slice(0, 6)), [...'GIF89a'].map((c) => c.charCodeAt(0)));
  assert.equal(bytes[bytes.length - 1], 0x3b);
});

test('median cut finds the dominant colours and the quantizer maps to them', () => {
  const rgba = new Uint8ClampedArray(4000 * 4);
  for (let i = 0; i < 4000; i++) {
    const [r, g, b] = i < 2000 ? [250, 20, 20] : i < 3500 ? [20, 20, 240] : [240, 240, 30];
    rgba.set([r + (i % 3), g, b, 255], i * 4);
  }
  const palette = medianCut([rgba], 8);
  assert.ok(palette.length / 3 >= 3 && palette.length / 3 <= 8);
  const q = makeQuantizer(palette);
  const idx = q.quantize(Uint8ClampedArray.of(250, 20, 20, 255, 20, 20, 240, 255, 240, 240, 30, 255));
  assert.equal(new Set(idx).size, 3, 'the three colours stay distinct');
  for (let c = 0; c < 3; c++) {
    const want = [[250, 20, 20], [20, 20, 240], [240, 240, 30]][c];
    for (let k = 0; k < 3; k++) assert.ok(Math.abs(palette[3 * idx[c] + k] - want[k]) < 16, `colour ${c} channel ${k}`);
  }
  assert.throws(() => new GifEncoder({ width: 2, height: 2, palette: new Uint8Array(256 * 3) }));
});
