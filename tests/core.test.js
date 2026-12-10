import test from 'node:test';
import assert from 'node:assert/strict';

import { createNoise2D, mulberry32 } from '../src/core/noise.js';
import { gaussianBlur, gaussianKernel } from '../src/core/blur.js';
import { toGrayscale, resizeGray, percentile } from '../src/core/grayscale.js';
import { canny } from '../src/core/canny.js';
import { tracePaths } from '../src/core/tracePaths.js';
import {
  simplifyRDP, smoothKeepCorners, resamplePolyline, polylineLength, isClosed, reversePolyline,
} from '../src/core/simplify.js';
import { orderStrokes, travelDistance } from '../src/core/order.js';
import { createDrawing, addStyle, addStroke, finalizeDrawing, penPosition } from '../src/engine/drawOps.js';
import { sketchMode } from '../src/modes/sketch.js';
import { CancelledError } from '../src/core/job.js';

// ------------------------------------------------------------------ helpers

/** Gray image with a filled disc: white background, dark circle. */
function discImage(size, radius) {
  const g = new Float32Array(size * size).fill(235);
  const c = size / 2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (Math.hypot(x + 0.5 - c, y + 0.5 - c) <= radius) g[y * size + x] = 30;
    }
  }
  return g;
}

function rgbaFromGray(gray) {
  const out = new Uint8ClampedArray(gray.length * 4);
  for (let i = 0; i < gray.length; i++) {
    out[4 * i] = out[4 * i + 1] = out[4 * i + 2] = gray[i];
    out[4 * i + 3] = 255;
  }
  return out;
}

// -------------------------------------------------------------------- noise

test('noise is deterministic, bounded and smooth', () => {
  const a = createNoise2D(5);
  const b = createNoise2D(5);
  const c = createNoise2D(6);
  let diffSeed = 0;
  let max = 0;
  let sum = 0;
  let maxStep = 0;
  const N = 4000;
  for (let i = 0; i < N; i++) {
    const x = i * 0.037 - 20;
    const y = i * 0.021 + 3;
    assert.equal(a(x, y), b(x, y));
    if (a(x, y) !== c(x, y)) diffSeed++;
    const v = a(x, y);
    max = Math.max(max, Math.abs(v));
    sum += v;
    maxStep = Math.max(maxStep, Math.abs(a(x + 0.01, y) - v));
  }
  assert.ok(diffSeed > N * 0.9, 'different seeds give different fields');
  assert.ok(max <= 1.05, `bounded (max ${max})`);
  assert.ok(Math.abs(sum / N) < 0.1, 'roughly zero mean');
  assert.ok(maxStep < 0.1, `smooth (max step ${maxStep})`);
});

test('mulberry32 yields floats in [0,1)', () => {
  const r = mulberry32(42);
  for (let i = 0; i < 1000; i++) {
    const v = r();
    assert.ok(v >= 0 && v < 1);
  }
});

// --------------------------------------------------------------------- blur

test('gaussian kernel sums to one', () => {
  const k = gaussianKernel(1.7);
  assert.ok(Math.abs(k.reduce((a, b) => a + b, 0) - 1) < 1e-5);
});

for (const sigma of [1.4, 6]) {
  test(`blur (sigma ${sigma}) preserves energy and spreads an impulse by about sigma`, () => {
    const n = 81;
    const src = new Float32Array(n * n);
    src[40 * n + 40] = 1000;
    const out = gaussianBlur(src, n, n, sigma);
    let sum = 0;
    let varX = 0;
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const v = out[y * n + x];
        sum += v;
        varX += v * (x - 40) * (x - 40);
      }
    }
    assert.ok(Math.abs(sum - 1000) < 1, `energy ${sum}`);
    const measured = Math.sqrt(varX / sum);
    assert.ok(Math.abs(measured - sigma) / sigma < 0.15, `sigma ${measured} vs ${sigma}`);
  });
}

test('blur of a constant image stays constant (edge clamping)', () => {
  for (const sigma of [1.4, 5]) {
    const out = gaussianBlur(new Float32Array(30 * 20).fill(77), 30, 20, sigma);
    for (const v of out) assert.ok(Math.abs(v - 77) < 1e-3);
  }
});

// ---------------------------------------------------------------- grayscale

test('grayscale, resize and percentile basics', () => {
  const rgba = new Uint8ClampedArray([255, 255, 255, 255, 0, 0, 0, 255, 0, 0, 0, 0, 255, 0, 0, 255]);
  const g = toGrayscale(rgba, 4, 1);
  assert.ok(Math.abs(g[0] - 255) < 1e-3 && g[1] === 0);
  assert.ok(Math.abs(g[2] - 255) < 1e-3, 'transparent pixels become white');
  assert.ok(Math.abs(g[3] - 0.2126 * 255) < 1e-2);

  const flat = resizeGray(new Float32Array(100 * 60).fill(9), 100, 60, 33, 17);
  for (const v of flat) assert.ok(Math.abs(v - 9) < 1e-4);
  const half = resizeGray(Float32Array.from([0, 10, 20, 30, 0, 10, 20, 30]), 4, 2, 2, 1);
  assert.deepEqual(Array.from(half), [5, 25]); // exact 2x2 block averages

  const values = Float32Array.from({ length: 1000 }, (_, i) => i);
  assert.ok(Math.abs(percentile(values, 0.9) - 900) < 3);
});

// -------------------------------------------------------------------- canny

test('canny finds a ring of edges on a disc, close to the true radius', () => {
  const size = 160;
  const radius = 50;
  const { edges } = canny(discImage(size, radius), size, size, { level: 0.4 });
  let count = 0;
  let worst = 0;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (!edges[y * size + x]) continue;
      count++;
      worst = Math.max(worst, Math.abs(Math.hypot(x + 0.5 - size / 2, y + 0.5 - size / 2) - radius));
    }
  }
  const circumference = 2 * Math.PI * radius;
  assert.ok(count > circumference * 0.9 && count < circumference * 1.6, `edge pixels ${count}`);
  assert.ok(worst < 2, `edges within 2px of the true circle (worst ${worst})`);
});

test('canny on a flat image finds nothing, and higher thresholds find fewer edges', () => {
  const flat = canny(new Float32Array(64 * 64).fill(128), 64, 64);
  assert.equal(flat.edges.reduce((a, b) => a + b, 0), 0);

  const g = discImage(120, 40);
  for (let i = 0; i < g.length; i++) g[i] += (((i * 7919) % 17) - 8) * 1.2; // mild texture
  const lo = canny(g, 120, 120, { level: 0.05 }).edges.reduce((a, b) => a + b, 0);
  const hi = canny(g, 120, 120, { level: 0.9 }).edges.reduce((a, b) => a + b, 0);
  assert.ok(lo >= hi, `${lo} >= ${hi}`);
});

// ------------------------------------------------------------------- tracing

test('tracePaths turns a ring into one closed loop', () => {
  const size = 160;
  const { edges } = canny(discImage(size, 50), size, size);
  const paths = tracePaths(edges, size, size, { minPixels: 8 });
  const long = paths.filter((p) => polylineLength(p) > 100);
  assert.equal(long.length, 1, `one long loop (got ${long.length})`);
  assert.ok(isClosed(long[0]) || polylineLength(long[0]) > 2 * Math.PI * 50 * 0.97);
});

test('tracePaths follows separate lines and keeps endpoints', () => {
  const w = 40;
  const h = 20;
  const e = new Uint8Array(w * h);
  for (let x = 3; x < 30; x++) e[5 * w + x] = 1; // horizontal line
  for (let y = 8; y < 18; y++) e[y * w + 10] = 1; // vertical line
  const paths = tracePaths(e, w, h, { minPixels: 3 });
  assert.equal(paths.length, 2);
  const lengths = paths.map(polylineLength).sort((a, b) => a - b);
  assert.ok(Math.abs(lengths[0] - 9) < 1.01 && Math.abs(lengths[1] - 26) < 1.01, lengths.join(','));
  const covered = paths.reduce((a, p) => a + p.length / 2, 0);
  assert.equal(covered, 27 + 10);
});

test('tracePaths connects a T junction to its parent stroke', () => {
  const w = 30;
  const h = 30;
  const e = new Uint8Array(w * h);
  for (let x = 2; x < 28; x++) e[10 * w + x] = 1;
  for (let y = 11; y < 25; y++) e[y * w + 15] = 1;
  const paths = tracePaths(e, w, h, { minPixels: 3 });
  let touching = 0;
  for (const p of paths) {
    const a = [p[0], p[1]];
    const b = [p[p.length - 2], p[p.length - 1]];
    for (const q of [a, b]) if (Math.abs(q[1] - 10.5) < 1.6 && Math.abs(q[0] - 15.5) < 1.6) touching++;
  }
  assert.ok(touching >= 1, 'one stroke ends on the junction');
});

// ----------------------------------------------------------------- simplify

test('RDP collapses a noisy straight line and keeps a real corner', () => {
  const pts = [];
  for (let i = 0; i <= 50; i++) pts.push(i, (i % 2) * 0.2);
  const s = simplifyRDP(Float32Array.from(pts), 0.5);
  assert.equal(s.length / 2, 2);

  const corner = Float32Array.from([0, 0, 10, 0, 20, 0, 20, 10, 20, 20]);
  const sc = simplifyRDP(corner, 0.5);
  assert.deepEqual(Array.from(sc), [0, 0, 20, 0, 20, 20]);
});

test('resample gives even spacing and keeps end points', () => {
  const pts = Float32Array.from([0, 0, 100, 0, 100, 50]);
  const r = resamplePolyline(pts, 5);
  assert.equal(r[0], 0);
  assert.equal(r[r.length - 2], 100);
  assert.equal(r[r.length - 1], 50);
  for (let i = 2; i < r.length - 2; i += 2) {
    const d = Math.hypot(r[i] - r[i - 2], r[i + 1] - r[i - 1]);
    assert.ok(Math.abs(d - 5) < 1e-3, `spacing ${d}`);
  }
  assert.ok(Math.abs(polylineLength(r) - 150) < 1e-2);
});

test('smoothKeepCorners rounds curves but keeps square corners exactly', () => {
  const square = Float32Array.from([0, 0, 40, 0, 40, 40, 0, 40, 0, 0]);
  const s = smoothKeepCorners(square, 2, 35);
  const has = (x, y) => {
    for (let i = 0; i < s.length; i += 2) if (Math.hypot(s[i] - x, s[i + 1] - y) < 1e-4) return true;
    return false;
  };
  assert.ok(has(0, 0) && has(40, 0) && has(40, 40) && has(0, 40), 'corners preserved');
  assert.ok(isClosed(s));

  // an octagon-ish circle becomes smoother: shorter total length, no vertex outside the hull
  const poly = [];
  for (let i = 0; i <= 12; i++) poly.push(50 + 40 * Math.cos((i / 12) * Math.PI * 2), 50 + 40 * Math.sin((i / 12) * Math.PI * 2));
  const smooth = smoothKeepCorners(Float32Array.from(poly), 2, 35);
  assert.ok(smooth.length > poly.length);
  assert.ok(polylineLength(smooth) < polylineLength(Float32Array.from(poly)));
});

test('reversePolyline flips order', () => {
  assert.deepEqual(Array.from(reversePolyline(Float32Array.from([1, 2, 3, 4, 5, 6]))), [5, 6, 3, 4, 1, 2]);
});

// ------------------------------------------------------------------- order

test('orderStrokes keeps every stroke once and shortens pen travel', () => {
  const rand = mulberry32(3);
  const strokes = [];
  for (let i = 0; i < 400; i++) {
    const x = rand() * 900;
    const y = rand() * 600;
    strokes.push(Float32Array.from([x, y, x + rand() * 30 - 15, y + rand() * 30 - 15]));
  }
  const ordered = orderStrokes(strokes, 900, 600);
  assert.equal(ordered.length, strokes.length);
  const key = (s) => [Math.min(s[0], s[2]).toFixed(3), Math.min(s[1], s[3]).toFixed(3)].join(',');
  assert.equal(new Set(ordered.map(key)).size, new Set(strokes.map(key)).size);
  assert.ok(travelDistance(ordered) < travelDistance(strokes) * 0.25, 'much less pen travel than random order');
});

test('orderStrokes handles tiny inputs', () => {
  assert.deepEqual(orderStrokes([], 10, 10), []);
  const one = [Float32Array.from([0, 0, 1, 1])];
  assert.equal(orderStrokes(one, 10, 10).length, 1);
});

// ------------------------------------------------------------------ drawOps

test('penPosition follows strokes and glides between them', () => {
  const d = createDrawing({ width: 100, height: 100, background: { color: '#fff' } });
  const s = addStyle(d, { color: '#000', width: 1 });
  addStroke(d, Float32Array.from([0, 0, 10, 0]), s, 0, 100);
  addStroke(d, Float32Array.from([20, 10, 20, 30]), s, 200, 300);
  finalizeDrawing(d);
  assert.equal(d.duration, 300);
  assert.deepEqual(penPosition(d, 50), { x: 5, y: 0, down: true });
  const mid = penPosition(d, 150);
  assert.equal(mid.down, false);
  assert.ok(Math.abs(mid.x - 15) < 1e-6 && Math.abs(mid.y - 5) < 1e-6);
  assert.deepEqual(penPosition(d, 250), { x: 20, y: 20, down: true });
});

// ------------------------------------------------------------- sketch mode

const DEFAULTS = Object.fromEntries(sketchMode.controls.filter((c) => c.id).map((c) => [c.id, c.default]));

function fakeImage(gray, size) {
  const data = rgbaFromGray(gray);
  return { id: 1, width: size, height: size, getImageData: () => ({ data }) };
}

test('sketch: analyze finds strokes and build makes a consistent drawing', async () => {
  const size = 200;
  const image = fakeImage(discImage(size, 60), size);
  const progress = [];
  const analysis = await sketchMode.analyze(image, DEFAULTS, { onProgress: (f) => progress.push(f) });
  assert.ok(analysis.strokes.length >= 1);
  assert.ok(progress.length >= 5 && progress.every((v, i) => i === 0 || v >= progress[i - 1]), 'monotonic progress');

  const drawing = sketchMode.build(analysis, DEFAULTS, { image });
  assert.ok(drawing.ops.length >= 1);
  assert.ok(drawing.duration >= 1000);
  for (let i = 1; i < drawing.ops.length; i++) assert.ok(drawing.ops[i].t0 >= drawing.ops[i - 1].t0, 'ops sorted');
  for (const op of drawing.ops) {
    assert.ok(op.t1 >= op.t0 && op.len >= 0 && op.cum.length === op.pts.length / 2);
    assert.ok(drawing.styles[op.style]);
  }
  // closed loops stay closed after wobble (the offset depends on position only)
  const loop = drawing.ops.find((op) => isClosed(op.pts));
  assert.ok(loop, 'the disc outline is a closed loop');
});

test('sketch: every pen and paper combination builds', async () => {
  const size = 120;
  const image = fakeImage(discImage(size, 30), size);
  const analysis = await sketchMode.analyze(image, DEFAULTS, {});
  for (const pen of ['ink', 'pencil', 'marker', 'chalk']) {
    for (const paper of ['paper', 'white', 'chalkboard', 'blueprint']) {
      const d = sketchMode.build(analysis, { ...DEFAULTS, penStyle: pen, paper }, { image });
      assert.ok(d.ops.length > 0 && d.styles.length > 0 && d.penOps.length > 0, `${pen}/${paper}`);
    }
  }
  for (const preset of sketchMode.presets) {
    const d = sketchMode.build(analysis, { ...DEFAULTS, ...preset.values }, { image });
    assert.ok(d.duration > 0);
  }
});

test('sketch: analyze can be cancelled', async () => {
  const size = 120;
  const image = fakeImage(discImage(size, 30), size);
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(() => sketchMode.analyze(image, DEFAULTS, { signal: ac.signal }), CancelledError);

  const ac2 = new AbortController();
  await assert.rejects(
    () => sketchMode.analyze(image, DEFAULTS, { signal: ac2.signal, onProgress: (f) => f > 0.4 && ac2.abort() }),
    CancelledError
  );
});

test('sketch: a blank image yields an empty but valid drawing', async () => {
  const size = 80;
  const image = fakeImage(new Float32Array(size * size).fill(200), size);
  const analysis = await sketchMode.analyze(image, DEFAULTS, {});
  assert.equal(analysis.strokes.length, 0);
  const d = sketchMode.build(analysis, DEFAULTS, { image });
  assert.equal(d.ops.length, 0);
  assert.ok(d.duration > 0);
});

// -------------------------------------------------------------- image sizing

import { fitWithin, drawingSize, MAX_DIMENSION } from '../src/core/loadImage.js';

test('fitWithin never upscales and keeps the aspect ratio', () => {
  assert.deepEqual(fitWithin(800, 600), { width: 800, height: 600 });
  const big = fitWithin(9000, 6000);
  assert.equal(big.width, MAX_DIMENSION);
  assert.ok(Math.abs(big.width / big.height - 1.5) < 0.01);
  const tall = fitWithin(3000, 12000);
  assert.equal(tall.height, MAX_DIMENSION);
  assert.ok(Math.abs(tall.width / tall.height - 0.25) < 0.01);
  assert.deepEqual(fitWithin(1, 1), { width: 1, height: 1 });
});

test('drawingSize puts the long side between 1000 and 1600 design pixels', () => {
  for (const [w, h] of [[200, 150], [1000, 500], [1400, 1400], [1600, 900], [40, 40], [320, 1200]]) {
    const s = drawingSize(w, h);
    const long = Math.max(s.width, s.height);
    assert.ok(long >= 1000 && long <= 1600, `${w}x${h} -> ${s.width}x${s.height}`);
    assert.ok(Math.abs(s.width / s.height - w / h) / (w / h) < 0.01, 'aspect preserved');
  }
});
