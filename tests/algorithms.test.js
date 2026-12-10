import test from 'node:test';
import assert from 'node:assert/strict';

import { mulberry32 } from '../src/core/noise.js';
import { CancelledError } from '../src/core/job.js';
import { catmullRom } from '../src/core/spline.js';
import {
  buildNeighbors, nearestNeighborTour, TwoOpt, tourLength, openPath, pathLength, solveTSP,
} from '../src/core/tsp.js';
import { buildDensity, stipple } from '../src/core/stipple.js';
import { solveStippleTour } from '../src/core/stippleTour.js';
import { paintImage, packLayers, unpackLayers, rasterStroke } from '../src/core/painter.js';
import { nailPositions, solveStringArt, threadSequences } from '../src/core/stringArt.js';
import { enhance } from '../src/core/tone.js';
import { PdfDocument, buildNailPdf } from '../src/export/pdf.js';
import { buildNailCsv, buildNailText, sequenceText } from '../src/export/nailList.js';
import { runWorker, WorkerUnavailableError } from '../src/workers/client.js';

const randomPoints = (n, w, h, seed) => {
  const rand = mulberry32(seed);
  const xs = new Float32Array(n);
  const ys = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    xs[i] = rand() * w;
    ys[i] = rand() * h;
  }
  return { xs, ys };
};

// ------------------------------------------------------------------- spline

test('spline passes through every control point and stays well behaved', () => {
  const pts = Float32Array.from([0, 0, 100, 0, 100, 5, 300, 5, 300, 200, 310, 200]);
  const smooth = catmullRom(pts, { smoothness: 1, spacing: 4 });
  for (let i = 0; i < pts.length; i += 2) {
    let hit = false;
    for (let k = 0; k < smooth.length; k += 2) if (Math.hypot(smooth[k] - pts[i], smooth[k + 1] - pts[i + 1]) < 1e-3) hit = true;
    assert.ok(hit, `control point ${i / 2} is on the curve`);
  }
  assert.ok([...smooth].every(Number.isFinite));
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (let k = 0; k < smooth.length; k += 2) {
    minX = Math.min(minX, smooth[k]); maxX = Math.max(maxX, smooth[k]);
    minY = Math.min(minY, smooth[k + 1]); maxY = Math.max(maxY, smooth[k + 1]);
  }
  // centripetal parametrisation: hardly any overshoot even with very uneven spacing
  assert.ok(minX > -8 && maxX < 320 && minY > -8 && maxY < 210, `bounds ${minX},${maxX},${minY},${maxY}`);
});

test('spline smoothness 0 is the straight polyline; duplicates and tiny inputs are safe', () => {
  const pts = Float32Array.from([0, 0, 50, 10, 120, 40]);
  assert.deepEqual(Array.from(catmullRom(pts, { smoothness: 0 })), Array.from(pts));
  const dup = catmullRom(Float32Array.from([5, 5, 5, 5, 5, 5, 20, 20, 20, 20]), { spacing: 2 });
  assert.ok([...dup].every(Number.isFinite));
  assert.deepEqual(Array.from(catmullRom(Float32Array.from([1, 2]))), [1, 2]);
  assert.equal(catmullRom(new Float32Array(0)).length, 0);
  // blending: halfway smoothness lies between the straight and the curved version
  const bend = Float32Array.from([0, 0, 100, 0, 100, 100, 0, 100]);
  const full = catmullRom(bend, { smoothness: 1, spacing: 5 });
  const half = catmullRom(bend, { smoothness: 0.5, spacing: 5 });
  assert.equal(full.length, half.length);
  let differs = false;
  for (let i = 0; i < full.length; i++) if (Math.abs(full[i] - half[i]) > 0.01) differs = true;
  assert.ok(differs);
});

// ---------------------------------------------------------------------- tsp

test('K nearest neighbours match a brute-force search', () => {
  const { xs, ys } = randomPoints(300, 500, 400, 4);
  const K = 6;
  const nb = buildNeighbors(xs, ys, K);
  for (let i = 0; i < 300; i += 7) {
    const all = [];
    for (let j = 0; j < 300; j++) if (j !== i) all.push([(xs[j] - xs[i]) ** 2 + (ys[j] - ys[i]) ** 2, j]);
    all.sort((a, b) => a[0] - b[0]);
    const want = all.slice(0, K).map((e) => e[0]);
    const got = Array.from(nb.slice(i * K, i * K + K)).map((j) => (xs[j] - xs[i]) ** 2 + (ys[j] - ys[i]) ** 2);
    for (let q = 0; q < K; q++) assert.ok(Math.abs(want[q] - got[q]) < 1e-3, `point ${i} neighbour ${q}`);
  }
});

test('TSP: valid tours, 2-opt beats nearest neighbour, near the expected optimum', () => {
  const n = 1500;
  const W = 1000;
  const H = 700;
  const { xs, ys } = randomPoints(n, W, H, 8);
  const nn = nearestNeighborTour(xs, ys, 0);
  assert.equal(new Set(nn).size, n);
  const solver = new TwoOpt(xs, ys, nn.slice(), buildNeighbors(xs, ys, 8), 8);
  while (!solver.run(1000)) { /* run to convergence */ }
  assert.equal(new Set(solver.tour).size, n, '2-opt keeps a valid permutation');
  const before = tourLength(xs, ys, nn);
  const after = tourLength(xs, ys, solver.tour);
  const expectedOptimum = 0.7124 * Math.sqrt(n * W * H);
  assert.ok(after < before * 0.92, `2-opt shortens the tour (${before.toFixed(0)} -> ${after.toFixed(0)})`);
  assert.ok(after < expectedOptimum * 1.2, `within 20% of the random-uniform optimum (${(after / expectedOptimum).toFixed(3)})`);
});

test('openPath cuts exactly the longest edge', () => {
  const { xs, ys } = randomPoints(200, 300, 300, 2);
  const tour = nearestNeighborTour(xs, ys, 0);
  const open = openPath(xs, ys, tour);
  assert.equal(new Set(open).size, 200);
  let longest = 0;
  for (let i = 0; i < 200; i++) longest = Math.max(longest, Math.hypot(xs[tour[i]] - xs[tour[(i + 1) % 200]], ys[tour[i]] - ys[tour[(i + 1) % 200]]));
  assert.ok(Math.abs(pathLength(xs, ys, open) - (tourLength(xs, ys, tour) - longest)) < 1e-2);
});

test('solveTSP handles tiny and degenerate inputs', () => {
  for (const n of [0, 1, 2, 3, 4, 7]) {
    const { xs, ys } = randomPoints(n, 50, 50, n + 1);
    const { order } = solveTSP(xs, ys);
    assert.equal(order.length, n);
    assert.equal(new Set(order).size, n);
  }
  const same = new Float32Array(20).fill(10); // 20 identical points
  assert.equal(new Set(solveTSP(same, same.slice()).order).size, 20);
});

// ------------------------------------------------------------------ stipple

function halfDarkDensity(w, h) {
  const gray = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) gray[y * w + x] = x < w / 2 ? 30 + 90 * (x / (w / 2)) : 255;
  return buildDensity(gray, w, h, { tone: 'dark', contrast: 50 });
}

test('stippling puts dots on the dark side, denser where darker, and spaces them out', () => {
  const w = 300;
  const h = 200;
  const density = halfDarkDensity(w, h);
  const xy = stipple(density, w, h, 3000, { iterations: 12, rand: mulberry32(2) });
  assert.equal(xy.length, 6000);
  let dark = 0;
  let nearHalf = 0;
  let farHalf = 0;
  for (let i = 0; i < xy.length; i += 2) {
    if (xy[i] < w / 2) dark++;
    if (xy[i] < w / 4) nearHalf++;
    else if (xy[i] < w / 2) farHalf++;
  }
  assert.ok(dark / 3000 > 0.99, `dots on the dark half: ${dark}`);
  assert.ok(nearHalf > farHalf, 'the darker quarter gets more dots than the lighter one');
  for (let i = 0; i < xy.length; i += 2) assert.ok(xy[i] > 0 && xy[i] < w && xy[i + 1] > 0 && xy[i + 1] < h);

  const meanNN = (p) => {
    const n = p.length / 2;
    let sum = 0;
    for (let i = 0; i < n; i++) {
      let best = Infinity;
      for (let j = 0; j < n; j++) if (j !== i) best = Math.min(best, (p[2 * i] - p[2 * j]) ** 2 + (p[2 * i + 1] - p[2 * j + 1]) ** 2);
      sum += Math.sqrt(best);
    }
    return sum / n;
  };
  const raw = stipple(density, w, h, 800, { iterations: 0, rand: mulberry32(3) });
  const relaxed = stipple(density, w, h, 800, { iterations: 12, rand: mulberry32(3) });
  assert.ok(meanNN(relaxed) > meanNN(raw) * 1.3, 'Lloyd relaxation spreads the dots evenly');
});

test('density: tone flips, blank images give no dots', () => {
  const gray = new Float32Array(40 * 40).fill(30);
  for (let i = 0; i < 400; i++) gray[i] = 230;
  const dark = buildDensity(gray, 40, 40, { tone: 'dark', local: 0 });
  const light = buildDensity(gray, 40, 40, { tone: 'light', local: 0 });
  assert.ok(dark[1000] > dark[10] && light[10] > light[1000]);
  const blank = buildDensity(new Float32Array(100).fill(255), 10, 10, { tone: 'dark' });
  assert.equal(stipple(blank, 10, 10, 50, { iterations: 3, rand: mulberry32(1) }).length, 0);
  const tone = enhance(Float32Array.from({ length: 400 }, (_, i) => (i % 20) / 20), 20, 20, { contrast: 50, local: 0 });
  assert.ok([...tone].every((v) => v >= 0 && v <= 1));
});

test('stipple + TSP job returns a permutation and monotonic progress', () => {
  const w = 160;
  const h = 120;
  const progress = [];
  const { xy, order } = solveStippleTour({ density: halfDarkDensity(w, h), width: w, height: h }, { count: 1200, iterations: 6 }, (f) => progress.push(f));
  assert.equal(xy.length / 2, 1200);
  assert.equal(new Set(order).size, 1200);
  assert.ok(progress.every((v, i) => i === 0 || v >= progress[i - 1] - 1e-9), 'progress never goes backwards');
  assert.equal(progress[progress.length - 1], 1);
  assert.equal(solveStippleTour({ density: new Float32Array(100), width: 10, height: 10 }, { count: 100 }).order.length, 0);
});

// ------------------------------------------------------------------ painter

function twoToneImage(w, h) {
  const r = new Float32Array(w * h);
  const g = new Float32Array(w * h);
  const b = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (x < w / 2) { r[i] = 220; g[i] = 60 + (y / h) * 60; b[i] = 50; } else { r[i] = 40; g[i] = 90; b[i] = 200 - (y / h) * 60; }
    }
  }
  return { r, g, b };
}

test('painter reproduces the image with layered strokes and shrinking brushes', async () => {
  const w = 120;
  const h = 90;
  const src = twoToneImage(w, h);
  const result = await paintImage(src, w, h, { radii: [10, 5, 2.5], threshold: 30, maxSteps: 12, seed: 3 });
  assert.equal(result.layers.length, 3);
  assert.deepEqual(result.layers.map((l) => l.radius), [10, 5, 2.5]);
  assert.ok(result.error < 30, `mean colour error ${result.error.toFixed(1)}`);
  assert.ok(result.layers[0].strokes.length > 5, 'the first layer covers the canvas');
  for (const layer of result.layers) {
    for (const s of layer.strokes) {
      assert.equal(s.color.length, 3);
      assert.ok(s.pts.length >= 2 && s.pts.length % 2 === 0);
      for (let i = 0; i < s.pts.length; i += 2) assert.ok(s.pts[i] >= 0 && s.pts[i] < w && s.pts[i + 1] >= 0 && s.pts[i + 1] < h);
    }
  }
  const coarseOnly = await paintImage(src, w, h, { radii: [10], threshold: 30, maxSteps: 12, seed: 3 });
  assert.ok(result.error < coarseOnly.error, 'finer layers reduce the error');
});

test('painter is deterministic, cancellable, and its packing round-trips', async () => {
  const w = 60;
  const h = 40;
  const src = twoToneImage(w, h);
  const options = { radii: [6, 3], threshold: 25, maxSteps: 8, seed: 5 };
  const a = await paintImage(src, w, h, options);
  const b = await paintImage(src, w, h, options);
  assert.equal(a.strokeCount, b.strokeCount);
  assert.equal(a.error, b.error);

  const packed = packLayers(a.layers);
  const back = unpackLayers(packed);
  assert.equal(back.length, a.layers.length);
  back.forEach((layer, li) => {
    assert.equal(layer.radius, a.layers[li].radius);
    assert.equal(layer.strokes.length, a.layers[li].strokes.length);
    layer.strokes.forEach((s, si) => {
      assert.deepEqual(Array.from(s.pts), Array.from(a.layers[li].strokes[si].pts));
      assert.deepEqual(s.color, a.layers[li].strokes[si].color.map(Math.round));
    });
  });

  const ac = new AbortController();
  ac.abort();
  await assert.rejects(() => paintImage(src, w, h, options, { signal: ac.signal }), CancelledError);
});

test('rasterStroke paints a round-capped, anti-aliased capsule', () => {
  const w = 40;
  const h = 20;
  const canvas = { r: new Float32Array(w * h), g: new Float32Array(w * h), b: new Float32Array(w * h) };
  rasterStroke(canvas, w, h, Float32Array.from([10, 10.3, 30, 10.3]), 4, [255, 0, 0]);
  assert.equal(canvas.r[10 * w + 20], 255, 'centre is fully covered');
  assert.equal(canvas.r[2 * w + 20], 0, 'far away is untouched');
  assert.ok(canvas.r[10 * w + 7] > 0, 'the round cap extends past the end point');
  const edge = canvas.r[14 * w + 20];
  assert.ok(edge > 0 && edge < 255, `anti-aliased edge (${edge})`);
  rasterStroke(canvas, w, h, Float32Array.from([35, 5]), 2, [0, 255, 0]); // a single point is a dot
  assert.equal(canvas.g[5 * w + 35], 255);
});

// --------------------------------------------------------------- string art

test('nail positions lie on the circle / square, clockwise from the top', () => {
  const { xs, ys } = nailPositions('circle', 120, 500, 35);
  for (let i = 0; i < 120; i++) assert.ok(Math.abs(Math.hypot(xs[i] - 250, ys[i] - 250) - 215) < 1e-3);
  assert.ok(Math.abs(xs[0] - 250) < 1e-3 && ys[0] < 250, 'nail 0 is at the top');
  assert.ok(xs[30] > 250, 'numbering runs clockwise');
  const sq = nailPositions('square', 100, 500, 35);
  for (let i = 0; i < 100; i++) {
    const onEdge = Math.abs(sq.xs[i] - 35) < 1e-3 || Math.abs(sq.xs[i] - 465) < 1e-3 || Math.abs(sq.ys[i] - 35) < 1e-3 || Math.abs(sq.ys[i] - 465) < 1e-3;
    assert.ok(onEdge, `square nail ${i} is on the frame`);
  }
});

function discTarget(S, radius) {
  const t = new Float32Array(S * S);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) if (Math.hypot(x - S / 2, y - S / 2) < radius) t[y * S + x] = 0.8;
  return t;
}

test('string art winds one continuous thread that reproduces the target', () => {
  const S = 160;
  const nails = nailPositions('circle', 90, S, 8);
  const target = discTarget(S, 40);
  const res = solveStringArt({ targets: [target], size: S, nailsX: nails.xs, nailsY: nails.ys }, { lines: 500, opacity: 0.1 });
  assert.ok(res.count > 100);
  for (let k = 1; k < res.count; k++) assert.equal(res.lines[3 * k + 1], res.lines[3 * (k - 1) + 2], 'each line starts where the last ended');
  const seen = new Set();
  for (let k = 0; k < res.count; k++) {
    const a = res.lines[3 * k + 1];
    const b = res.lines[3 * k + 2];
    const key = Math.min(a, b) * 1000 + Math.max(a, b);
    assert.ok(!seen.has(key), 'no line is wound twice');
    seen.add(key);
  }
  // render with additive opacity and compare the error with a blank canvas
  const out = new Float32Array(S * S);
  const px = Array.from(nails.xs, Math.round);
  const py = Array.from(nails.ys, Math.round);
  for (let k = 0; k < res.count; k++) {
    const a = res.lines[3 * k + 1];
    const b = res.lines[3 * k + 2];
    const n = Math.max(Math.abs(px[b] - px[a]), Math.abs(py[b] - py[a]));
    for (let i = 0; i <= n; i++) out[Math.round(py[a] + ((py[b] - py[a]) * i) / n) * S + Math.round(px[a] + ((px[b] - px[a]) * i) / n)] += 0.1;
  }
  let blank = 0;
  let drawn = 0;
  for (let i = 0; i < S * S; i++) {
    blank += target[i] ** 2;
    drawn += (target[i] - Math.min(out[i], 1)) ** 2;
  }
  assert.ok(drawn < blank * 0.6, `error falls from ${blank.toFixed(0)} to ${drawn.toFixed(0)}`);
});

test('string art is deterministic: fewer lines are exactly a prefix of more lines', () => {
  const S = 120;
  const nails = nailPositions('circle', 70, S, 6);
  const target = discTarget(S, 30);
  const problem = { targets: [target], size: S, nailsX: nails.xs, nailsY: nails.ys };
  const short = solveStringArt(problem, { lines: 150, opacity: 0.1 });
  const long = solveStringArt(problem, { lines: 400, opacity: 0.1 });
  assert.equal(short.count, 150);
  assert.deepEqual(Array.from(short.lines), Array.from(long.lines.slice(0, 150 * 3)));
});

test('string art stops when nothing is left to improve and supports several threads', () => {
  const S = 100;
  const nails = nailPositions('circle', 60, S, 5);
  const blank = solveStringArt({ targets: [new Float32Array(S * S)], size: S, nailsX: nails.xs, nailsY: nails.ys }, { lines: 300, opacity: 0.1 });
  assert.equal(blank.count, 0);

  const red = discTarget(S, 30);
  const none = new Float32Array(S * S);
  const multi = solveStringArt({ targets: [red, none, none], size: S, nailsX: nails.xs, nailsY: nails.ys }, { lines: 200, opacity: 0.1 });
  const seqs = threadSequences(multi.lines, multi.count, 3);
  assert.ok(seqs[0].length > 20 && seqs[1].length === 0 && seqs[2].length === 0, 'only the thread that is needed gets used');
  assert.deepEqual(threadSequences(Int32Array.of(0, 5, 9, 0, 9, 2), 2, 1), [[5, 9, 2]]);
});

// ------------------------------------------------------- nail lists and PDF

const sampleMeta = (shape = 'circle', nails = 60, threads = 1) => {
  const { xs, ys } = nailPositions(shape, nails, 1000, 70);
  const rand = mulberry32(9);
  return {
    shape, nails, lines: 200 * threads,
    positions: { xs: Array.from(xs), ys: Array.from(ys), size: 1000 },
    threads: Array.from({ length: threads }, (_, t) => ({
      name: ['Cyan', 'Magenta', 'Yellow'][t] || 'Black', color: '#000',
      sequence: [0, ...Array.from({ length: 200 }, () => Math.floor(rand() * nails))],
    })),
  };
};

test('nail list formats', () => {
  assert.equal(sequenceText([0, 147, 32]), 'Nail 0 -> 147 -> 32');
  const meta = sampleMeta('circle', 60, 2);
  const csv = buildNailCsv(meta).trim().split('\r\n');
  assert.equal(csv[0], 'thread,step,from_nail,to_nail');
  assert.equal(csv.length, 1 + 400);
  const [name, step, from, to] = csv[1].split(',');
  assert.equal(name, 'Cyan');
  assert.equal(step, '1');
  assert.equal(Number(from), meta.threads[0].sequence[0]);
  assert.equal(Number(to), meta.threads[0].sequence[1]);
  const text = buildNailText(meta);
  assert.match(text, /Cyan thread \(200 lines\)/);
  assert.match(text, /Nail \d+ -> \d+/);
});

test('the PDF writer produces a structurally valid file', () => {
  const doc = buildNailPdf(sampleMeta('circle', 220, 1));
  const pdf = doc.build();
  assert.ok(pdf.startsWith('%PDF-1.4'));
  assert.ok(pdf.trimEnd().endsWith('%%EOF'));
  assert.ok(![...pdf].some((c) => c.charCodeAt(0) > 126), 'pure ASCII, so offsets are byte offsets');

  // every xref offset must point at "<n> 0 obj"
  const start = Number(/startxref\n(\d+)\n%%EOF/.exec(pdf)[1]);
  assert.ok(pdf.slice(start).startsWith('xref'));
  const [, header, ...rest] = pdf.slice(start).split('\n');
  const total = Number(header.split(' ')[1]);
  const entries = rest.slice(1, total);
  assert.equal(entries.length, total - 1);
  entries.forEach((line, i) => {
    const offset = Number(line.slice(0, 10));
    assert.ok(pdf.slice(offset).startsWith(`${i + 1} 0 obj`), `object ${i + 1} sits at its xref offset`);
  });
  const pages = /\/Count (\d+)/.exec(pdf)[1];
  assert.equal(Number(pages), doc.pages.length);
  assert.ok(doc.pages.length >= 2, 'a cover page plus at least one list page');
  assert.match(pdf, /Nail/);
  assert.match(pdf, /\(Cyan thread\)/);
});

test('PDF text is escaped and cleaned', () => {
  const doc = new PdfDocument({ title: 'T (1)' });
  const page = doc.addPage(200, 200);
  page.text(10, 10, 'a (b) \\ c \u00e9');
  page.circle(50, 50, 10, { stroke: [0, 0, 0], fill: [1, 0, 0] });
  page.rect(5, 5, 20, 20, { stroke: [0, 0, 1] });
  page.line(0, 0, 100, 100);
  const pdf = doc.build();
  assert.match(pdf, /\(a \\\(b\\\) \\\\ c \?\) Tj/);
  assert.match(pdf, /\/Title \(T \\\(1\\\)\)/);
  assert.ok(pdf.includes('re') && pdf.includes(' c h B'));
});

// ---------------------------------------------------------- worker client

class FakeWorker {
  constructor(script) {
    this.script = script;
    this.terminated = false;
    FakeWorker.last = this;
  }
  postMessage(message) {
    setTimeout(() => this.script(this, message), 1);
  }
  terminate() {
    this.terminated = true;
  }
}

test('runWorker: progress, result, and the worker is always terminated', async () => {
  const progress = [];
  const result = await runWorker(
    () => new FakeWorker((w, m) => {
      w.onmessage({ data: { type: 'progress', fraction: 0.5, label: 'half' } });
      w.onmessage({ data: { type: 'done', value: m.x * 2 } });
    }),
    { x: 21 },
    { onProgress: (f, l) => progress.push([f, l]) }
  );
  assert.equal(result.value, 42);
  assert.deepEqual(progress, [[0.5, 'half']]);
  assert.equal(FakeWorker.last.terminated, true);
});

test('runWorker: errors, cancellation and missing workers', async () => {
  await assert.rejects(
    () => runWorker(() => new FakeWorker((w) => w.onmessage({ data: { type: 'error', message: 'boom' } })), {}),
    /boom/
  );
  assert.equal(FakeWorker.last.terminated, true);

  const ac = new AbortController();
  const pending = runWorker(() => new FakeWorker(() => { /* never answers */ }), {}, { signal: ac.signal });
  setTimeout(() => ac.abort(), 5);
  await assert.rejects(() => pending, CancelledError);
  assert.equal(FakeWorker.last.terminated, true, 'cancelling terminates the worker');

  const already = new AbortController();
  already.abort();
  await assert.rejects(() => runWorker(() => { throw new Error('should not be created'); }, {}, { signal: already.signal }), CancelledError);

  await assert.rejects(() => runWorker(() => { throw new Error('no workers here'); }, {}), WorkerUnavailableError);
  await assert.rejects(
    () => runWorker(() => new FakeWorker((w) => w.onerror({ message: 'failed to load', preventDefault() {} })), {}),
    WorkerUnavailableError
  );
});
