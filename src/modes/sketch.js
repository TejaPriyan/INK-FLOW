/**
 * Sketch Replay: a photo becomes a line drawing that is redrawn stroke by stroke.
 *
 * Upgrades:
 *   - Runs heavy edge-detection / tracing / 2-opt ordering in `sketch.worker.js`
 *     (with automatic cooperative fallback when Web Workers are unavailable).
 *   - Distinct translucent Marker style (no longer identical to Ink!) plus new
 *     Fountain Pen, Soft Charcoal, and Calligraphy Brush pens & Kraft / Sepia papers.
 *   - Separate (scaleX, scaleY) mapping fixes extreme aspect ratios.
 *   - Memoised wobbled stroke geometries make color/width/paper changes instant.
 */
import { stage } from '../core/job.js';
import { toGrayscale, resizeGray } from '../core/grayscale.js';
import { gaussianBlur } from '../core/blur.js';
import { sobel, nonMaxSuppression, hysteresis, cannyThresholds } from '../core/canny.js';
import { tracePaths } from '../core/tracePaths.js';
import { simplifyRDP, smoothPolyline, smoothKeepCorners, resamplePolyline, polylineLength } from '../core/simplify.js';
import { orderStrokes } from '../core/order.js';
import { createNoise2D } from '../core/noise.js';
import { drawingSize } from '../core/loadImage.js';
import { createDrawing, addStyle, addStrokeGeometry, strokeGeometry, finalizeDrawing } from '../engine/drawOps.js';
import { runWorker, WorkerUnavailableError } from '../workers/client.js';

const BLUR_SIGMA = 1.4;
const MAX_STROKES = 14000;
const lerp = (a, b, t) => a + (b - a) * t;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

const createWorker = () => new Worker(new URL('../workers/sketch.worker.js', import.meta.url), { type: 'module' });

/** Drawing surfaces: background look plus the colour of the pen-tip marker. */
export const PAPERS = {
  paper: {
    label: 'Paper',
    background: { color: '#f5f2e9', texture: 'paper', vignette: 0.1, vignetteColor: '70,55,30' },
    cursor: '#2d4fd6',
  },
  white: { label: 'Clean white', background: { color: '#ffffff' }, cursor: '#2d4fd6' },
  kraft: {
    label: 'Toned kraft',
    background: { color: '#d8c5a8', texture: 'kraft', vignette: 0.16, vignetteColor: '55,35,15' },
    cursor: '#1c2436',
  },
  sepia: {
    label: 'Vintage parchment',
    background: { color: '#efe4cc', texture: 'paper', vignette: 0.22, vignetteColor: '85,52,20' },
    cursor: '#7c3a1d',
  },
  chalkboard: {
    label: 'Chalkboard',
    background: { color: '#25322d', texture: 'chalkboard', vignette: 0.45, vignetteColor: '0,0,0' },
    cursor: '#ffd166',
  },
  blueprint: {
    label: 'Blueprint',
    background: { color: '#1c4a9a', texture: 'blueprint', vignette: 0.35, vignetteColor: '0,10,40' },
    cursor: '#ffe27a',
  },
};

/**
 * Pens: each pass is one stroke op per traced stroke.
 * Marker now uses authentic translucent layered felt-tip strokes that darken on overlap;
 * Fountain, Charcoal, and Brush pen add expressive fine-art media.
 */
export const PEN_STYLES = {
  ink: { label: 'Ink pen', passes: [{ width: 1, jitter: 0, primary: true }] },
  fountain: {
    label: 'Fountain pen',
    passes: [
      { width: 1.55, jitter: 0.35, alpha: 0.24 },
      { width: 0.85, jitter: 0, primary: true },
    ],
  },
  marker: {
    label: 'Marker',
    passes: [
      { width: 1.45, jitter: 0.2, alpha: 0.42, cap: 'square' },
      { width: 0.95, jitter: 0, alpha: 0.78, cap: 'square', primary: true },
    ],
  },
  pencil: {
    label: 'Pencil',
    passes: [
      { width: 2.3, jitter: 0.9, texture: 'grain', grain: 0.2, cell: 3 },
      { width: 1, jitter: 0.35, texture: 'grain', grain: 0.82, cell: 2, primary: true },
    ],
  },
  charcoal: {
    label: 'Soft charcoal',
    passes: [
      { width: 3.1, jitter: 1.4, texture: 'grain', grain: 0.22, cell: 3, alpha: 0.55 },
      { width: 1.65, jitter: 0.6, texture: 'grain', grain: 0.65, cell: 2, alpha: 0.85 },
      { width: 0.95, jitter: 0.25, texture: 'grain', grain: 0.88, cell: 2, primary: true },
    ],
  },
  brushpen: {
    label: 'Brush pen',
    passes: [
      { width: 2.0, jitter: 0.55, alpha: 0.32 },
      { width: 1.15, jitter: 0.15, primary: true },
    ],
  },
  chalk: {
    label: 'Chalk',
    passes: [
      { width: 2.7, jitter: 1.3, texture: 'grain', grain: 0.14, cell: 3 },
      { width: 1, jitter: 0.5, texture: 'grain', grain: 0.62, cell: 2, primary: true },
    ],
  },
};

const options = (table) => Object.entries(table).map(([value, v]) => ({ value, label: v.label }));

// ------------------------------------------------------------------ analysis

async function analyzeMainThread(image, aw, ah, params, ctx) {
  const d = params.detail / 100;

  await stage(ctx, 0.02, 'Reading pixels');
  let gray = toGrayscale(image.getImageData().data, image.width, image.height);
  if (aw !== image.width || ah !== image.height) gray = resizeGray(gray, image.width, image.height, aw, ah);

  await stage(ctx, 0.14, 'Smoothing noise');
  const blurred = gaussianBlur(gray, aw, ah, BLUR_SIGMA);

  await stage(ctx, 0.26, 'Measuring gradients');
  const { gx, gy, mag } = sobel(blurred, aw, ah);

  await stage(ctx, 0.4, 'Thinning edges');
  const nms = nonMaxSuppression(gx, gy, mag, aw, ah);

  await stage(ctx, 0.5, 'Linking edges');
  const { low, high } = cannyThresholds(mag, params.edgeThreshold / 100);
  const edges = hysteresis(nms, aw, ah, low, high);

  await stage(ctx, 0.6, 'Tracing strokes');
  const raw = tracePaths(edges, aw, ah, { minPixels: 4 });

  await stage(ctx, 0.72, 'Simplifying lines');
  const epsilon = lerp(1.4, 0.55, d);
  const minLength = lerp(16, 6, d);
  let strokes = [];
  for (const path of raw) {
    const smooth = smoothKeepCorners(simplifyRDP(smoothPolyline(path, 2), epsilon), 2, 35);
    if (polylineLength(smooth) >= minLength) strokes.push(smooth);
  }
  if (strokes.length > MAX_STROKES) {
    strokes = strokes
      .map((s) => ({ s, len: polylineLength(s) }))
      .sort((a, b) => b.len - a.len)
      .slice(0, MAX_STROKES)
      .map((e) => e.s);
  }

  await stage(ctx, 0.84, 'Ordering strokes');
  const ordered = orderStrokes(strokes, aw, ah);

  await stage(ctx, 1, 'Done');
  return { width: aw, height: ah, strokes: ordered, cache: new Map(), wobbleCache: new Map() };
}

/** Heavy stage: image -> ordered polylines in "analysis pixels". Runs in a Web Worker when available. */
async function analyze(image, params, ctx) {
  const d = params.detail / 100;
  const longSide = Math.max(image.width, image.height);
  const k = Math.min(1, Math.round(lerp(360, 1100, d)) / longSide);
  const aw = Math.max(32, Math.round(image.width * k));
  const ah = Math.max(32, Math.round(image.height * k));

  if (typeof Worker === 'function') {
    await stage(ctx, 0.02, 'Handing over to a background worker');
    const rgbaCopy = new Uint8ClampedArray(image.getImageData().data);
    try {
      const done = await runWorker(
        createWorker,
        {
          rgba: rgbaCopy,
          srcWidth: image.width,
          srcHeight: image.height,
          aw,
          ah,
          detail: params.detail,
          edgeThreshold: params.edgeThreshold,
        },
        {
          transfer: [rgbaCopy.buffer],
          signal: ctx.signal,
          onProgress: (f, label) => ctx.onProgress && ctx.onProgress(0.02 + 0.98 * f, label),
        }
      );
      const strokes = [];
      let off = 0;
      for (let i = 0; i < done.lengths.length; i++) {
        const len = done.lengths[i];
        strokes.push(done.pts.subarray(off, off + len));
        off += len;
      }
      return { width: done.width, height: done.height, strokes, cache: new Map(), wobbleCache: new Map() };
    } catch (err) {
      if (!(err instanceof WorkerUnavailableError)) throw err;
    }
  }
  return analyzeMainThread(image, aw, ah, params, ctx);
}

// --------------------------------------------------------------------- build

/**
 * Polylines scaled into drawing space with separate (scaleX, scaleY) and re-sampled evenly.
 * Also supports legacy 3-argument signature `(analysis, scale, spacing)`.
 */
export function resampledStrokes(analysis, scaleX, scaleY, spacing) {
  const sx = scaleX;
  const sy = spacing === undefined ? scaleX : scaleY;
  const sp = spacing === undefined ? scaleY : spacing;
  const key = `${sx.toFixed(4)}|${sy.toFixed(4)}|${sp.toFixed(3)}`;
  if (!analysis.cache) analysis.cache = new Map();
  let cached = analysis.cache.get(key);
  if (!cached) {
    cached = analysis.strokes.map((s) => {
      const scaled = new Float32Array(s.length);
      for (let i = 0; i < s.length; i += 2) {
        scaled[i] = s[i] * sx;
        scaled[i + 1] = s[i + 1] * sy;
      }
      return resamplePolyline(scaled, sp);
    });
    analysis.cache.clear();
    analysis.cache.set(key, cached);
  }
  return cached;
}

/**
 * Hand-drawn wobble: smooth position-based Perlin offsets. Because the offset depends on
 * where a point IS (not which stroke owns it), strokes that meet keep meeting and closed
 * loops stay closed, while the whole drawing gains a gentle human tremor.
 */
export function wobble(pts, amp, jitter, pass, noise, unit) {
  if (amp <= 0 && jitter <= 0) return pts;
  const out = new Float32Array(pts.length);
  const f1 = 1 / (46 * unit);
  const f2 = 1 / (11 * unit);
  const f3 = f2 * 1.7;
  const shift = pass * 53.7;
  for (let i = 0; i < pts.length; i += 2) {
    const x = pts[i];
    const y = pts[i + 1];
    let dx = amp * (noise(x * f1, y * f1) + 0.35 * noise(x * f2 + 17.1, y * f2 + 3.3));
    let dy = amp * (noise(x * f1 + 91.7, y * f1 + 47.3) + 0.35 * noise(x * f2 + 5.5, y * f2 + 29.9));
    if (jitter > 0) {
      dx += jitter * noise(x * f3 + shift, y * f3);
      dy += jitter * noise(x * f3, y * f3 + shift + 11);
    }
    out[i] = x + dx;
    out[i + 1] = y + dy;
  }
  return out;
}

/** Memoised wobbled geometries per (scaleX, scaleY, wobble, penStyle) so color/width/paper are instant. */
function wobbledGeometries(analysis, size, unit, penKey, pen, wobbleAmt) {
  const sx = size.width / analysis.width;
  const sy = size.height / analysis.height;
  const key = `${sx.toFixed(4)}|${sy.toFixed(4)}|${penKey}|${wobbleAmt.toFixed(2)}`;
  if (!analysis.wobbleCache) analysis.wobbleCache = new Map();
  let cached = analysis.wobbleCache.get(key);
  if (cached) return cached;

  const strokes = resampledStrokes(analysis, sx, sy, Math.max(1.5, 2.6 * unit));
  const noise = createNoise2D(7);
  const amp = wobbleAmt * unit;
  const lengths = new Float32Array(strokes.length);
  let totalLength = 0;
  const passes = strokes.map((base, i) => {
    const len = polylineLength(base);
    lengths[i] = len;
    totalLength += len;
    return pen.passes.map((pass, p) => strokeGeometry(wobble(base, amp, pass.jitter * unit, p, noise, unit)));
  });
  cached = { strokes, lengths, totalLength, passes };
  analysis.wobbleCache.clear();
  analysis.wobbleCache.set(key, cached);
  return cached;
}

/** Light stage: analysis + style params -> timed Drawing. Runs in a few ms. */
function build(analysis, params, { image }) {
  const size = drawingSize(image.width, image.height);
  const unit = Math.max(size.width, size.height) / 1000;
  const paper = PAPERS[params.paper] || PAPERS.paper;
  const penKey = PEN_STYLES[params.penStyle] ? params.penStyle : 'ink';
  const pen = PEN_STYLES[penKey];

  const drawing = createDrawing({
    width: size.width,
    height: size.height,
    background: { ...paper.background },
    cursor: params.showPen ? { color: paper.cursor, radius: 3.6 * unit } : null,
    meta: {
      mode: 'sketch',
      strokes: analysis.strokes.length,
      status: `${analysis.strokes.length.toLocaleString('en-US')} strokes`,
      emptyMessage: 'No edges found. Try lowering the edge threshold.',
    },
  });
  const styleIds = pen.passes.map((pass) =>
    addStyle(drawing, {
      color: params.lineColor,
      width: Math.max(0.3, params.lineWidth * pass.width * unit),
      alpha: pass.alpha,
      cap: pass.cap || 'round',
      join: 'round',
      texture: pass.texture,
      grain: pass.grain,
      grainCell: pass.cell,
    })
  );

  const { strokes, lengths, totalLength, passes } = wobbledGeometries(analysis, size, unit, penKey, pen, params.wobble);

  const targetMs = clamp((totalLength / unit) * 0.32, 8000, 32000);
  const penSpeed = totalLength > 0 ? totalLength / (targetMs * 0.88) : 1;

  let t = 0;
  let prev = null;
  for (let i = 0; i < strokes.length; i++) {
    const base = strokes[i];
    if (prev) t += clamp(Math.hypot(base[0] - prev[0], base[1] - prev[1]) / (penSpeed * 6), 0, 160);
    const duration = Math.max(4, lengths[i] / penSpeed);
    const geoms = passes[i];
    for (let p = 0; p < pen.passes.length; p++) {
      addStrokeGeometry(drawing, geoms[p], styleIds[p], t, t + duration, !!pen.passes[p].primary);
    }
    t += duration;
    prev = [base[base.length - 2], base[base.length - 1]];
  }
  finalizeDrawing(drawing);
  drawing.duration = Math.max(drawing.duration, 1000);
  return drawing;
}

// ---------------------------------------------------------------- definition

export const sketchMode = {
  id: 'sketch',
  label: 'Sketch Replay',
  short: 'Sketch',
  icon: 'pencil',
  tagline: 'Finds the edges in your image and redraws them stroke by stroke with expressive hand-drawn media.',
  busyTitle: 'Tracing your image',
  available: true,
  cacheKeys: ['detail', 'edgeThreshold'],
  controls: [
    { group: 'Line work' },
    {
      id: 'detail', label: 'Detail level', type: 'range', min: 0, max: 100, step: 1, default: 60, heavy: true,
      hint: 'Low is bold and simple. High traces fine lines but takes longer.',
    },
    {
      id: 'edgeThreshold', label: 'Edge threshold', type: 'range', min: 0, max: 100, step: 1, default: 40, heavy: true,
      hint: 'Raise it to keep only the strongest edges.',
    },
    { group: 'Pen' },
    { id: 'penStyle', label: 'Pen', type: 'select', options: options(PEN_STYLES), default: 'ink' },
    {
      id: 'lineWidth', label: 'Line width', type: 'range', min: 0.5, max: 8, step: 0.1, default: 1.9,
      format: (v) => `${v.toFixed(1)} px`,
    },
    { id: 'lineColor', label: 'Line color', type: 'color', default: '#141826' },
    {
      id: 'wobble', label: 'Hand wobble', type: 'range', min: 0, max: 10, step: 0.1, default: 1.8,
      format: (v) => v.toFixed(1),
      hint: 'How much the pen drifts off the exact edge.',
    },
    { group: 'Surface' },
    { id: 'paper', label: 'Paper', type: 'select', options: options(PAPERS), default: 'paper' },
    { id: 'showPen', label: 'Show pen tip', type: 'toggle', default: true },
  ],
  presets: [
    {
      id: 'pencil', label: 'Pencil',
      values: { penStyle: 'pencil', lineColor: '#3a3d46', lineWidth: 1.5, wobble: 2.6, paper: 'paper', detail: 70, edgeThreshold: 32 },
    },
    {
      id: 'ink', label: 'Ink pen',
      values: { penStyle: 'ink', lineColor: '#141826', lineWidth: 1.9, wobble: 1.8, paper: 'paper', detail: 60, edgeThreshold: 40 },
    },
    {
      id: 'fountain', label: 'Fountain',
      values: { penStyle: 'fountain', lineColor: '#1d2d50', lineWidth: 1.8, wobble: 1.4, paper: 'sepia', detail: 68, edgeThreshold: 36 },
    },
    {
      id: 'charcoal', label: 'Charcoal',
      values: { penStyle: 'charcoal', lineColor: '#232220', lineWidth: 2.5, wobble: 3.0, paper: 'kraft', detail: 56, edgeThreshold: 36 },
    },
    {
      id: 'marker', label: 'Marker',
      values: { penStyle: 'marker', lineColor: '#1b3f8f', lineWidth: 4.6, wobble: 2.2, paper: 'white', detail: 32, edgeThreshold: 48 },
    },
    {
      id: 'chalk', label: 'Chalk',
      values: { penStyle: 'chalk', lineColor: '#f3f0e6', lineWidth: 2.6, wobble: 2.8, paper: 'chalkboard', detail: 55, edgeThreshold: 38 },
    },
    {
      id: 'blueprint', label: 'Blueprint',
      values: { penStyle: 'ink', lineColor: '#e8f3ff', lineWidth: 1.4, wobble: 0.4, paper: 'blueprint', detail: 72, edgeThreshold: 34 },
    },
  ],
  analyze,
  build,
};
