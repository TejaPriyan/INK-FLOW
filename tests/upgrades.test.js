import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';

import { createNoise2D, fbm2 } from '../src/core/noise.js';
import { gaussianBlur, gaussianKernel } from '../src/core/blur.js';
import { percentile, resizeGray } from '../src/core/grayscale.js';
import { hysteresis, sobel } from '../src/core/canny.js';
import { resamplePolyline, smoothPolyline } from '../src/core/simplify.js';
import { orderStrokes } from '../src/core/order.js';
import { catmullRom } from '../src/core/spline.js';
import { makeSampler } from '../src/core/stipple.js';
import { buildNeighbors, nearestNeighborTour, solveTSP, TwoOpt } from '../src/core/tsp.js';
import { packLayers, unpackLayers } from '../src/core/painterCodec.js';
import { nailPositions, squareNailSide } from '../src/core/stringLayout.js';
import { solveStringArt } from '../src/core/stringArt.js';
import { GifEncoder } from '../src/core/gif.js';
import { drawingSize } from '../src/core/loadImage.js';

import { Playback } from '../src/engine/playback.js';
import { Renderer } from '../src/engine/renderer.js';
import { createDrawing, addStyle, addStroke, finalizeDrawing } from '../src/engine/drawOps.js';
import { runWorker } from '../src/workers/client.js';

import { sketchMode } from '../src/modes/sketch.js';
import { portraitMode } from '../src/modes/portrait.js';
import { painterMode } from '../src/modes/painter.js';
import { onelineMode } from '../src/modes/oneline.js';
import { stringMode } from '../src/modes/string.js';
import { whiteboardMode } from '../src/modes/whiteboard.js';
import { MODES } from '../src/modes/index.js';
import { packPortrait, unpackPortrait } from '../src/core/portraitCodec.js';
import { penState } from '../src/engine/drawOps.js';

import { buildSvg, collectPaths, countPaths } from '../src/export/svg.js';
import { buildNailCsv, buildNailText, estimateThreadMeters, sequenceText } from '../src/export/nailList.js';
import { buildNailPdf, buildNailTemplatePdf } from '../src/export/pdf.js';
import { fileStem, formatBytes } from '../src/export/download.js';
import { gifSize } from '../src/export/gif.js';
import { Settings } from '../src/ui/settings.js';
import { computeSwVersion, precacheList, serviceWorkerSource } from '../scripts/pwa.js';

function makeTestImage(w = 120, h = 90) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const dx = x - w * 0.4;
      const dy = y - h * 0.5;
      const r = Math.hypot(dx, dy);
      if (r < h * 0.28) {
        data[i] = 215; data[i + 1] = 55; data[i + 2] = 40; data[i + 3] = 255;
      } else if (x > w * 0.65 && x < w * 0.85 && y > h * 0.2 && y < h * 0.8) {
        data[i] = 25; data[i + 1] = 35; data[i + 2] = 55; data[i + 3] = 255;
      } else {
        data[i] = 255; data[i + 1] = 255; data[i + 2] = 255; data[i + 3] = 255;
      }
    }
  }
  return {
    id: 'upgrade-test',
    name: 'Test Portrait',
    width: w,
    height: h,
    getImageData: () => ({ data, width: w, height: h }),
    release() {},
  };
}

function makeBlankImage(w = 60, h = 60) {
  const data = new Uint8ClampedArray(w * h * 4).fill(255);
  return {
    id: 'blank',
    name: 'Blank',
    width: w,
    height: h,
    getImageData: () => ({ data, width: w, height: h }),
    release() {},
  };
}

function fakeCtx() {
  return {
    save() {}, restore() {}, setTransform() {}, clearRect() {}, fillRect() {},
    beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, stroke() {}, fill() {},
    arc() {}, drawImage() {}, translate() {}, rotate() {}, scale() {},
    createPattern: () => ({}),
    canvas: { width: 0, height: 0 },
  };
}

function defaultsOf(mode) {
  const out = {};
  for (const c of mode.controls) out[c.id] = c.default;
  return out;
}

// --------------------------------------------------------------------------- core bug fixes

test('core fixes: fbm2 octaves<=0, gaussianKernel sigma<=0, blur wide strip', () => {
  const n2 = createNoise2D(1);
  assert.equal(fbm2(n2, 1.2, 3.4, 0), 0);
  assert.equal(fbm2(n2, 1.2, 3.4, -2), 0);
  const k = gaussianKernel(0);
  assert.equal(k.length, 1);
  assert.equal(k[0], 1);

  // Very short wide strip (64x3): rx must NOT be clamped by height!
  const w = 64, h = 3;
  const src = new Float32Array(w * h);
  src[1 * w + 32] = 1;
  const out = gaussianBlur(src, w, h, 6);
  assert.ok(out[1 * w + 38] > 0.005, 'wide strip blurs horizontally across full sigma');
});

test('core fixes: percentile clamps strictly to [0, max] and resizeGray upscales smoothly', () => {
  const arr = new Float32Array([0, 10, 20, 100]);
  assert.equal(percentile(arr, 0), 0);
  assert.ok(percentile(arr, 1) <= 100, 'p=1.0 never exceeds max');
  assert.ok(percentile(arr, 0.5, { nonZeroOnly: true }) >= 10);

  // Upscaling 2x2 ramp to 8x8 should produce intermediate values (bilinear, not stair-stepped)
  const small = new Float32Array([0, 1, 0, 1]);
  const up = resizeGray(small, 2, 2, 8, 8);
  const mid = up[4 * 8 + 4];
  assert.ok(mid > 0.1 && mid < 0.9, `expected smooth upscaled mid value, got ${mid}`);
});

test('core fixes: hysteresis never wraps across row boundaries', () => {
  const w = 8, h = 4;
  const nms = new Float32Array(w * h);
  // Strong pixel on right edge of row 0, weak pixel on left edge of row 1 (not 8-connected!)
  nms[0 * w + (w - 1)] = 100;
  nms[1 * w + 0] = 50;
  const edges = hysteresis(nms, w, h, 30, 80);
  assert.equal(edges[0 * w + (w - 1)], 1);
  assert.equal(edges[1 * w + 0], 0, 'must not wrap from col w-1 to col 0 of next row');
});

test('core fixes: resamplePolyline preserves 2-point minimum and catmullRom guards spacing<=0', () => {
  const tiny = new Float32Array([0, 0, 1, 0]);
  const resampled = resamplePolyline(tiny, 100);
  assert.ok(resampled.length >= 4, 'short polyline never collapses to 1 point');
  assert.equal(resampled[0], 0);
  assert.equal(resampled[resampled.length - 2], 1);

  const safeSpline = catmullRom(new Float32Array([0, 0, 50, 50, 100, 0]), { spacing: 0 });
  assert.ok(safeSpline.length >= 6 && Number.isFinite(safeSpline[0]));

  // Taubin smooth should not shrink a circle significantly
  const ring = new Float32Array(32 * 2);
  for (let i = 0; i < 32; i++) {
    const a = (i / 32) * Math.PI * 2;
    ring[i * 2] = 50 + Math.cos(a) * 40;
    ring[i * 2 + 1] = 50 + Math.sin(a) * 40;
  }
  const smoothed = smoothPolyline(ring, 6);
  const rAfter = Math.hypot(smoothed[0] - 50, smoothed[1] - 50);
  assert.ok(rAfter > 38, `Taubin smoothing preserves loop radius (got ${rAfter})`);
});

test('core fixes: makeSampler rand=0 skips zero-density prefix cells', () => {
  const density = new Float32Array([0, 0, 0, 1]); // 2x2: only pixel (1,1) has weight
  const sampler = makeSampler(density, 2, 2, () => 0);
  const out = new Float32Array(2);
  sampler.sample(out, 0);
  assert.ok(out[0] >= 1 && out[1] >= 1, `expected sample inside (1,1), got (${out[0]}, ${out[1]})`);
});

test('core fixes: TSP handles negative coordinates and untangles 4-city bowtie', () => {
  const xs = new Float32Array([-50, -40, -10, -5]);
  const ys = new Float32Array([-30, -25, -5, 0]);
  const nb = buildNeighbors(xs, ys, 3);
  assert.equal(nb.length, 4 * 3);
  const tour = nearestNeighborTour(xs, ys, nb, 3);
  assert.deepEqual([...tour].sort((a, b) => a - b), [0, 1, 2, 3]);

  // 4-city bowtie: 0=(0,0), 1=(10,10), 2=(10,0), 3=(0,10) — diagonals cross!
  const bx = new Float32Array([0, 10, 10, 0]);
  const by = new Float32Array([0, 10, 0, 10]);
  const crossed = Int32Array.from([0, 1, 2, 3]);
  const nb4 = buildNeighbors(bx, by, 3);
  const opt = new TwoOpt(bx, by, crossed, nb4, 3);
  opt.run(100);
  let len = 0;
  for (let i = 0; i < 4; i++) {
    const a = crossed[i], b = crossed[(i + 1) % 4];
    len += Math.hypot(bx[a] - bx[b], by[a] - by[b]);
  }
  assert.ok(Math.abs(len - 40) < 1e-4, `4-city bowtie must untangle to perimeter 40, got ${len}`);

  const solved = solveTSP(bx, by, { K: 3 });
  assert.equal(solved.order.length, 4);
});

test('core fixes: orderStrokes guards empty strokes and rotates closed loops to minimize travel', () => {
  const empty = new Float32Array(0);
  // Long stroke (length 90) so it is chosen first, ending at (90, 0)
  const line = new Float32Array([0, 0, 90, 0]);
  // Smaller closed square at x=100..110 (perimeter 40), starting at far corner (110, 10)
  const sq = new Float32Array([110, 10, 100, 10, 100, 0, 110, 0, 110, 10]);
  const ordered = orderStrokes([empty, line, sq], 200, 200);
  assert.equal(ordered.length, 2, 'empty stroke dropped safely');
  // After line ending at (90,0), the closed square should rotate its seam to nearest vertex (100,0)
  const second = ordered[1];
  assert.equal(second[0], 100);
  assert.equal(second[1], 0);
  assert.equal(second[second.length - 2], 100);
  assert.equal(second[second.length - 1], 0);
});

test('core fixes: packLayers clamps out-of-range RGB values instead of modulo-256 wraparound', () => {
  const packed = packLayers([
    { brush: 10, strokes: [{ pts: new Float32Array([1, 2, 3, 4]), color: [-20, 300, 128.4] }] },
  ]);
  const [layer] = unpackLayers(packed);
  assert.deepEqual(layer.strokes[0].color, [0, 255, 128]);
});

test('core fixes: drawingSize always returns >= 1 and sobel supports needMag: false', () => {
  const tiny = drawingSize(10000, 1);
  assert.ok(tiny.width >= 1 && tiny.height >= 1);
  const s = sobel(new Float32Array(16), 4, 4, { needMag: false });
  assert.equal(s.mag, null);
  assert.equal(s.gx.length, 16);
});

// --------------------------------------------------------------------------- String Art & Modes upgrades

test('string art upgrades: square skips collinear same-side chords and resume matches full run', () => {
  const size = 64;
  const target = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (y < 4 || Math.hypot(x - 32, y - 32) < 16) target[y * size + x] = 0.9;
    }
  }
  const n = 40;
  const { xs, ys } = nailPositions('square', n, size, 2);
  const problem = { targets: [target], size, nailsX: xs, nailsY: ys, shape: 'square' };

  const full = solveStringArt(problem, { lines: 60, opacity: 0.14, keepState: true });
  assert.ok(full.count > 10, 'wound multiple lines');
  // Verify NO segment connects two interior nails on the exact same side of the square!
  for (let i = 0; i < full.count; i++) {
    const a = full.lines[i * 3 + 1];
    const b = full.lines[i * 3 + 2];
    const sa = squareNailSide(a, n);
    const sb = squareNailSide(b, n);
    if (sa >= 0 && sb >= 0) {
      assert.notEqual(sa, sb, `segment ${a}->${b} should not hug square side ${sa}`);
    }
  }

  // Incremental continuation from 30 -> 60 must produce the EXACT same triples as 60 from scratch
  const part1 = solveStringArt(problem, { lines: 30, opacity: 0.14, keepState: true });
  const part2 = solveStringArt(problem, { lines: 60, opacity: 0.14, resume: part1 });
  assert.equal(part2.count, full.count);
  assert.deepEqual(part2.lines, full.lines);
});

test('painter upgrades: all 7 mediums, studio underdrawing, brush cursor, and zero-freeze Soft Pastel', async () => {
  const img = makeTestImage(100, 80);
  const base = defaultsOf(painterMode);
  const analysis = await painterMode.analyze(img, { ...base, detail: 45, layers: 2 }, {});
  const mediums = ['oil', 'bristle', 'impasto', 'knife', 'watercolor', 'gouache', 'pastel'];
  const canvases = ['cream', 'white', 'linen', 'watercolor', 'charcoal', 'midnight'];

  for (const brushStyle of mediums) {
    const d = painterMode.build(analysis, { ...base, brushStyle, canvas: 'cream', showBrush: true }, { image: img });
    assert.ok(d.ops.length > 0, `${brushStyle} produces strokes`);
    assert.equal(d.cursor.kind, 'brush', `${brushStyle} attaches live paintbrush cursor`);
    // CRITICAL REGRESSION LOCK: Soft Pastel must NEVER emit per-style texture:'grain' (which froze the tab)
    assert.ok(d.styles.every((s) => s.texture !== 'grain'), `${brushStyle} emits zero per-style grain CanvasPatterns`);
    if (brushStyle === 'impasto') {
      assert.ok(d.styles.some((s) => s.color === '#ffffff'), 'impasto emits specular highlight strokes');
    }
    if (brushStyle === 'knife') {
      assert.ok(d.styles.some((s) => s.cap === 'butt'), 'palette knife uses chiseled flat caps');
    }
    if (brushStyle === 'watercolor') {
      assert.ok(d.styles.some((s) => s.composite === 'multiply'), 'watercolor uses multiply glaze');
    }
    if (brushStyle === 'pastel') {
      assert.equal(d.overlay.texture, 'pastel-paper', 'soft pastel uses global toothy pastel-paper overlay');
    }
  }
  for (const canvas of canvases) {
    const d = painterMode.build(analysis, { ...base, brushStyle: 'oil', canvas, showBrush: false }, { image: img });
    assert.ok(d.background && d.background.color, `canvas ${canvas} has valid background`);
    assert.equal(d.cursor, null);
  }

  // Charcoal underdrawing stage adds guide lines first + penPosition exposes live stroke color/width
  const plain = painterMode.build(analysis, { ...base, brushStyle: 'watercolor', underdrawing: false }, { image: img });
  const sketched = painterMode.build(analysis, { ...base, brushStyle: 'watercolor', underdrawing: true, paletteMood: 'warm' }, { image: img });
  assert.ok(sketched.ops.length > plain.ops.length, 'underdrawing adds charcoal sketch & ink-wash lines');
  const tip = penState(sketched, sketched.duration * 0.5);
  assert.ok(tip && /^#[0-9a-f]{6}$/.test(tip.color) && tip.width > 0, 'penState carries live stroke colour & width');

  // Pure white [255,255,255] stroke must quantize to exact #ffffff, not #f8f8f8
  const whiteAnalysis = {
    width: 100,
    height: 100,
    layers: [{ radius: 12, strokes: [{ pts: new Float32Array([10, 10, 90, 90]), color: [255, 255, 255] }] }],
    underdrawing: [],
  };
  const wd = painterMode.build(whiteAnalysis, { ...base, brushStyle: 'gouache', canvas: 'charcoal', showBrush: false }, { image: img });
  assert.equal(wd.styles[0].color, '#ffffff');
});

test('renderer safety cap: hundreds of grain styles never thrash createPattern or freeze UI', () => {
  const prevDoc = globalThis.document;
  let patternCalls = 0;
  const ctxMock = () => ({
    ...fakeCtx(),
    createPattern: () => { patternCalls++; return {}; },
  });
  globalThis.document = {
    createElement: () => ({ width: 0, height: 0, style: {}, getContext: ctxMock }),
  };
  try {
    const canvas = { width: 100, height: 100, style: {}, getContext: ctxMock };
    const renderer = new Renderer(canvas, { snapshots: false });
    const drawing = createDrawing({ width: 100, height: 100, background: { color: '#fff' } });
    for (let i = 0; i < 400; i++) {
      const hexC = `#${i.toString(16).padStart(6, '0')}`;
      addStyle(drawing, { color: hexC, width: 8, texture: 'grain', grain: 0.78, grainCell: 2 });
    }
    finalizeDrawing(drawing);
    renderer.setDrawing(drawing);
    assert.equal(patternCalls, 0, 'grain styles > 32 safely fold into flat alpha without creating patterns');
    renderer.destroy();
  } finally {
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
  }
});

test('artist portrait mode: cross-hatching, contour-flow, charcoal chalk, codec round-trip, and SVG export', async () => {
  const img = makeTestImage(120, 96);
  const blank = makeBlankImage(48, 48);
  const base = defaultsOf(portraitMode);

  // Classic cross-hatch analysis
  const cross = await portraitMode.analyze(img, { ...base, hatchStyle: 'crosshatch', shading: 75, detail: 65 }, {});
  assert.ok(cross.contours.length > 0, 'extracts structural facial/shape contours');
  assert.ok(cross.hatch1.length > 0 && cross.hatch2.length > 0, 'generates multi-tier cross-hatching');

  // Binary codec round-trip
  const packed = packPortrait(cross);
  const unpacked = unpackPortrait(packed);
  assert.equal(unpacked.contours.length, cross.contours.length);
  assert.equal(unpacked.hatch1.length, cross.hatch1.length);

  // Contour form-flow & parallel engraving modes
  const contourFlow = await portraitMode.analyze(img, { ...base, hatchStyle: 'contour', shading: 70 }, {});
  assert.ok(contourFlow.hatch1.length > 0, 'contour flow generates curved streamlines');
  const engraving = await portraitMode.analyze(img, { ...base, hatchStyle: 'parallel', shading: 70 }, {});
  assert.ok(engraving.hatch1.length > 0, 'parallel engraving generates tonal lines');

  // All 5 portrait mediums & artist cursor modes
  for (const medium of ['fountain', 'graphite', 'ballpoint', 'sepia', 'charcoal']) {
    const paper = medium === 'charcoal' ? 'kraft' : 'sketchbook';
    const d = portraitMode.build(cross, { ...base, medium, paper }, { image: img });
    assert.ok(d.ops.length > 10, `portrait medium ${medium} produces drawing`);
    assert.equal(d.cursor.kind, 'fountain-hand');
    assert.ok(d.cursor.hideAfter > 0);
    if (medium === 'charcoal') {
      assert.ok(d.styles.some((s) => s.color === '#fbf9f2'), 'charcoal on kraft emits white chalk highlight style');
    }
  }

  // SVG vector export works cleanly on Portrait drawings
  const dFountain = portraitMode.build(cross, { ...base, medium: 'fountain', cursorStyle: 'pen-only' }, { image: img });
  assert.equal(dFountain.cursor.penOnly, true);
  const svg = buildSvg(dFountain, { title: 'Artist Portrait' });
  assert.ok(svg.startsWith('<svg') && svg.includes('<path'));
  assert.ok(countPaths(dFountain) > 10);

  // Blank image produces 0 ops (triggers emptyMessage)
  const blankA = await portraitMode.analyze(blank, base, {});
  const blankD = portraitMode.build(blankA, base, { image: blank });
  assert.equal(blankD.ops.length, 0);
});

test('sketch, oneline, whiteboard & string upgrades: new pen/line/reveal styles and empty-image handling', async () => {
  const img = makeTestImage(96, 72);
  const blank = makeBlankImage(48, 48);

  const skBase = defaultsOf(sketchMode);
  const skAnalysis = await sketchMode.analyze(img, skBase, {});
  const ink = sketchMode.build(skAnalysis, { ...skBase, penStyle: 'ink', paper: 'white', lineColor: '#111111', lineWidth: 2 }, { image: img });
  const marker = sketchMode.build(skAnalysis, { ...skBase, penStyle: 'marker', paper: 'white', lineColor: '#111111', lineWidth: 2 }, { image: img });
  assert.ok(marker.styles[0].width > ink.styles[0].width, 'marker is thicker than ink');
  assert.ok(marker.styles[0].alpha < 1, 'marker is translucent');
  for (const penStyle of ['pencil', 'ink', 'fountain', 'marker', 'charcoal', 'brushpen', 'chalk']) {
    const d = sketchMode.build(skAnalysis, { ...skBase, penStyle, paper: 'kraft' }, { image: img });
    assert.ok(d.ops.length > 0, `sketch pen ${penStyle} builds`);
  }

  // One-line: translucent & glow styles
  const olBase = defaultsOf(onelineMode);
  const olAnalysis = await onelineMode.analyze(img, { ...olBase, dots: 80 }, {});
  const glow = onelineMode.build(olAnalysis, { ...olBase, lineStyle: 'glow', background: '#11141c', lineColor: '#d4af37' }, { image: img });
  assert.ok(glow.styles.some((s) => s.composite === 'lighter'), 'glow style uses additive halo pass on dark paper');

  // Whiteboard: radial bloom reveal + cursor.hideAfter + empty blank image yields 0 ops
  const wbBase = defaultsOf(whiteboardMode);
  const wb = whiteboardMode.build(skAnalysis, { ...wbBase, reveal: 'radial', handStyle: 'deep' }, { image: img });
  assert.equal(wb.cursor.kind, 'hand');
  assert.ok(wb.cursor.hideAfter > 0 && wb.cursor.hideAfter < wb.duration);

  const wbBlankAnalysis = await whiteboardMode.analyze(blank, wbBase, {});
  const wbBlank = whiteboardMode.build(wbBlankAnalysis, wbBase, { image: blank });
  assert.equal(wbBlank.ops.length, 0, 'blank whiteboard image triggers emptyMessage');

  // String art: blank image yields 0 ops (emptyMessage fires)
  const stBase = defaultsOf(stringMode);
  const stBlankAnalysis = await stringMode.analyze(blank, { ...stBase, nails: 60, lines: 100, threads: 'black' }, {});
  const stBlank = stringMode.build(stBlankAnalysis, { ...stBase, nails: 60, lines: 100, threads: 'black' }, { image: blank });
  assert.equal(stBlank.ops.length, 0, 'blank string art yields 0 ops');
});

// --------------------------------------------------------------------------- Engine & Worker fixes

test('engine fixes: Playback loop mode & seek across ended boundary emit state', () => {
  const pb = new Playback({ onFrame: () => {} });
  const events = [];
  pb.on('state', (s) => events.push(s));
  pb.load(10, 1); // loaded at end -> ended: true
  assert.equal(pb.ended, true);
  pb.seek(5);
  assert.equal(pb.ended, false);
  assert.ok(events.includes('paused'), 'seek out of ended state notifies listeners');

  let looped = false;
  pb.on('loop', (v) => { looped = v; });
  pb.setLoop(true);
  assert.equal(looped, true);
  assert.equal(pb.loop, true);
  pb.destroy();
});

test('engine fixes: Renderer respects strict maxSnaps cap and never snapshots final op', () => {
  const prevDoc = globalThis.document;
  globalThis.document = {
    createElement: () => ({ width: 0, height: 0, style: {}, getContext: () => fakeCtx() }),
  };
  try {
    const canvas = { width: 100, height: 100, style: {}, getContext: () => fakeCtx() };
    const renderer = new Renderer(canvas, { snapshots: true });
    renderer.resize(100, 100, 1);
    const drawing = createDrawing({ width: 100, height: 100, background: { color: '#fff' } });
    const style = addStyle(drawing, { color: '#000', width: 1 });
    // 9,000 ops (18 * 500) would exceed MAX_SNAPS=14 without the cap
    for (let i = 0; i < 9000; i++) {
      addStroke(drawing, new Float32Array([0, 0, 10, 10]), style, i, i + 1);
    }
    finalizeDrawing(drawing);
    renderer.setDrawing(drawing);
    renderer.render(9000);
    assert.ok(renderer.snaps.length <= 14, `expected <= 14 snapshots, got ${renderer.snaps.length}`);
    assert.ok(renderer.snaps.every((s) => s.count < drawing.ops.length), 'never snapshots final op');
    renderer.destroy();
  } finally {
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
  }
});

test('worker client fixes: handles synchronous postMessage throw and onmessageerror without leak', async () => {
  let terminated = 0;
  class ThrowPostWorker {
    postMessage() { throw new Error('DataCloneError'); }
    terminate() { terminated++; }
  }
  await assert.rejects(
    () => runWorker(() => new ThrowPostWorker(), { bad: true }),
    /DataCloneError/
  );
  assert.equal(terminated, 1);

  terminated = 0;
  class MsgErrWorker {
    postMessage() {
      setTimeout(() => this.onmessageerror && this.onmessageerror({}), 0);
    }
    terminate() { terminated++; }
  }
  await assert.rejects(
    () => runWorker(() => new MsgErrWorker(), {}),
    /Could not read/i
  );
  assert.equal(terminated, 1);
});

// --------------------------------------------------------------------------- Export upgrades

test('export fixes: GIF loop:null omits NETSCAPE2.0 and uses compact minCodeSize for small palettes', () => {
  const palette = new Uint8Array([255, 255, 255, 0, 0, 0, 255, 0, 0, 0, 0, 255]); // 4 colours + 1 transparent -> 3 bits (8 entries)
  const enc = new GifEncoder({ width: 8, height: 8, palette, loop: null });
  enc.addFrame(new Uint8Array(64).fill(0), 10);
  const bytes = enc.finish();
  const text = Buffer.from(bytes).toString('latin1');
  assert.ok(!text.includes('NETSCAPE2.0'), 'loop: null omits NETSCAPE2.0 application extension');
  // GCT size bits in packed byte at offset 10: 8 entries -> 2^(2+1) -> lower 3 bits === 2
  assert.equal(bytes[10] & 0x07, 2, 'Global Color Table shrinks to 8 entries instead of 256');
  assert.deepEqual(enc.finish(), bytes, 'finish() is idempotent');

  const tall = gifSize({ width: 100, height: 4000 }, 640);
  assert.ok(tall.width * tall.height <= 800_000, 'extreme aspect strip capped safely');
});

test('export upgrades: SVG countPaths, plotter mode, transparent, XML sanitization, and String Art nails', () => {
  const drawing = {
    width: 200, height: 200, duration: 5,
    background: { color: '#ffffff' },
    styles: [{ color: '#111111', width: 2, alpha: null, cap: 'round', join: 'round' }],
    ops: [
      { type: 'nails', xs: new Float32Array([100, 180, 100, 20]), ys: new Float32Array([20, 100, 180, 100]), color: '#8c8678', radius: 3 },
      { type: 'stroke', style: 0, pts: new Float32Array([10, 10, 50, 50]), t0: 0, t1: 2 },
      { type: 'stroke', style: 0, pts: new Float32Array([50, 50, 90, 10]), t0: 2, t1: 5 },
    ],
  };
  assert.equal(countPaths(drawing), collectPaths(drawing).length);

  const plotterSvg = buildSvg(drawing, { plotter: true, transparent: true, title: 'Bad\x00Title<script>' });
  assert.ok(!plotterSvg.includes('<rect'), 'transparent SVG omits background rect');
  assert.ok(!plotterSvg.includes('<style>'), 'plotter SVG uses inline attributes, no stylesheet');
  assert.ok(plotterSvg.includes('stroke="#111111"'), 'plotter path carries inline stroke attribute');
  assert.ok(plotterSvg.includes('<circle cx='), 'string art SVG includes nail pins');
  assert.ok(!plotterSvg.includes('\x00'), 'strips illegal XML 1.0 NUL control chars');
  assert.ok(plotterSvg.includes('&lt;script&gt;'), 'escapes title text');

  const animSvg = buildSvg(drawing, { animate: true });
  assert.ok(animSvg.includes('stroke-dasharray:none'), 'prefers-reduced-motion clears dasharray');
});

test('export upgrades: nailList RFC 4180 CSV, empty sequence, thread meter estimate, PDF square/empty/template', () => {
  assert.equal(sequenceText([]), '(none)');
  const meta = {
    shape: 'square',
    nails: 16,
    lines: 4,
    positions: nailPositions('square', 16, 1000, 40),
    threads: [
      { name: 'Thread, "A"', color: '#111111', sequence: [0, 5, 10, 15, 4] },
      { name: 'Unused Yellow', color: '#ffd000', sequence: [] },
    ],
  };
  const csv = buildNailCsv(meta);
  assert.ok(csv.includes('"Thread, ""A""",1,0,5'), 'escapes commas and quotes per RFC 4180');
  const est = estimateThreadMeters(meta, 40);
  assert.ok(est.totalMeters > 0.5 && est.perThread[1] === 0);

  const txt = buildNailText(meta, { boardCm: 40 });
  assert.ok(txt.includes('top-left corner'));
  assert.ok(txt.includes('not used'));

  const pdfStr = buildNailPdf(meta, { paper: 'letter', boardCm: 40, title: 'Square Test' }).build();
  assert.ok(pdfStr.startsWith('%PDF-1.4'));
  assert.ok(pdfStr.includes('top-left corner'), 'square PDF says top-left corner');
  assert.ok(!pdfStr.includes('undefined'), 'empty thread never writes "undefined"');
  assert.ok(pdfStr.includes('612 792'), 'US Letter media box applied');

  const tplStr = buildNailTemplatePdf(meta, { paper: 'a4', boardCm: 30, title: 'Square Test' }).build();
  assert.ok(tplStr.startsWith('%PDF-1.4'));
  assert.ok(tplStr.includes('%%EOF'));
  assert.ok(tplStr.includes('Scale check: 5.0 cm'), 'includes physical 5 cm scale verification bar');
  assert.ok(tplStr.includes('Tile '), 'tiles multi-page 1:1 template');

  assert.equal(fileStem('sketch', '---My Photo!!!---'), 'inkflow-sketch-my-photo');
  assert.equal(formatBytes(0), '0 B');
});

// --------------------------------------------------------------------------- Settings & PWA hardening

test('settings fixes: resists corrupted primitives/arrays/null and normalizes hex case', () => {
  const prevLS = globalThis.localStorage;
  try {
    for (const bad of ['null', '[]', '123', '"oops"', '{bad-json', '{"params":{"sketch":{"lineWidth":""}}}']) {
      globalThis.localStorage = { getItem: () => bad, setItem() {} };
      const s = new Settings(MODES);
      const p = s.params(sketchMode);
      assert.equal(p.penStyle, sketchMode.controls.find((c) => c.id === 'penStyle').default);
      assert.equal(p.lineWidth, sketchMode.controls.find((c) => c.id === 'lineWidth').default);
    }
    const saved = { params: { sketch: { lineColor: '#ABCDEF' } } };
    globalThis.localStorage = { getItem: () => JSON.stringify(saved), setItem() {} };
    const s = new Settings(MODES);
    assert.equal(s.params(sketchMode).lineColor, '#abcdef');
  } finally {
    if (prevLS === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = prevLS;
  }
});

test('PWA upgrades: waiting update respects SKIP_WAITING, ignores 206, and version hash busts on index.html change', async () => {
  const assets = precacheList(['assets/app-1.js', 'index.html']);
  const v1 = computeSwVersion({
    assets,
    bundle: { 'index.html': { source: '<html>v1</html>' }, 'assets/app-1.js': { code: 'console.log(1)' } },
  });
  const v2 = computeSwVersion({
    assets,
    bundle: { 'index.html': { source: '<html>v2</html>' }, 'assets/app-1.js': { code: 'console.log(1)' } },
  });
  assert.notEqual(v1, v2, 'changing index.html alone produces a new SW cache version');

  let skips = 0;
  const listeners = {};
  const putCalls = [];
  const store = new Map();
  const openCache = (name) => {
    if (!store.has(name)) store.set(name, new Map());
    const map = store.get(name);
    return {
      async addAll(reqs) { for (const r of reqs) map.set(r.url, { status: 200 }); },
      async put(req, res) { putCalls.push({ req, res }); map.set(req.url || req, res); },
      async match() { return undefined; },
    };
  };
  const sandbox = {
    self: {
      location: { origin: 'https://ink.test' },
      registration: { active: {} },
      addEventListener: (t, fn) => { listeners[t] = fn; },
      skipWaiting: () => { skips++; },
      clients: { claim: async () => {} },
    },
    caches: { open: async (n) => openCache(n), keys: async () => [...store.keys()], delete: async (n) => store.delete(n) },
    Request: class { constructor(u) { this.url = new URL(u, 'https://ink.test/sw.js').href; this.method = 'GET'; } },
    Response: class {
      constructor(b, { status = 200 } = {}) { this.body = b; this.status = status; this.ok = status >= 200 && status < 300; }
      clone() { return new sandbox.Response(this.body, { status: this.status }); }
      static error() { return { status: 0, isError: true }; }
    },
    fetch: async () => new sandbox.Response('partial', { status: 206 }),
    URL,
    Promise,
  };
  vm.runInNewContext(serviceWorkerSource({ version: 'v9', assets }), sandbox);

  let wait = Promise.resolve();
  listeners.install({ waitUntil: (p) => { wait = p; } });
  await wait;
  assert.equal(skips, 0, 'update waits instead of interrupting active tab chunks');

  listeners.message({ data: { type: 'SKIP_WAITING' } });
  assert.equal(skips, 1, 'SKIP_WAITING message triggers activation');

  let respP = null;
  listeners.fetch({
    request: { url: 'https://ink.test/video.mp4', method: 'GET', mode: 'cors' },
    respondWith: (p) => { respP = p; },
  });
  const resp = await respP;
  assert.equal(resp.status, 206);
  assert.equal(putCalls.length, 0, '206 Partial Content is never cached');
});
