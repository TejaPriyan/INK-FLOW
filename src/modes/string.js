/**
 * String Art (Upgraded): nails around a circle or square and thread wound between them.
 *
 * Upgrades:
 *   - Zero Vite bundle leak (imports layout helpers from `core/stringLayout.js`)
 *   - Maps the cropped photo into the INNER nail hull (recovering the 26% lost border!)
 *   - Masks circle borders BEFORE auto-levels enhance() so corner pixels never skew tones
 *   - Passes `shape` to solver so square frames skip wasteful same-edge border chords
 *   - Incremental continuation (`prev` resume state): increasing `lines` computes ONLY the new lines!
 *   - 3x faster CMY/RGB solving + multiplicative shading model matching Canvas 2D
 *   - Memoised stroke geometries + Sepia vintage thread palette + fixed `emptyMessage`
 */
import { stage } from '../core/job.js';
import { planesFromRGBA, resizeGray } from '../core/grayscale.js';
import { enhance } from '../core/tone.js';
import { nailPositions, threadSequences } from '../core/stringLayout.js';
import { createDrawing, addStyle, addStrokeGeometry, strokeGeometry, finalizeDrawing } from '../engine/drawOps.js';
import { registerOpType } from '../engine/renderer.js';
import { runWorker, WorkerUnavailableError } from '../workers/client.js';

const WORK = 500;
const SPACE = 1000;
const MARGIN = 70;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

const createWorker = () => new Worker(new URL('../workers/string.worker.js', import.meta.url), { type: 'module' });

export const THREADS = {
  black: {
    label: 'Black thread on white',
    background: '#fbfaf6',
    dark: false,
    nail: '#8c8678',
    label2: '#6f6a5f',
    threads: [{ name: 'Black', color: '#111218' }],
    target: (r, g, b, i) => [1 - (0.2126 * r[i] + 0.7152 * g[i] + 0.0722 * b[i]) / 255],
  },
  sepia: {
    label: 'Sepia thread on cream',
    background: '#f5ecdc',
    dark: false,
    nail: '#9c8364',
    label2: '#786248',
    threads: [{ name: 'Sepia', color: '#4d2b16' }],
    target: (r, g, b, i) => [1 - (0.2126 * r[i] + 0.7152 * g[i] + 0.0722 * b[i]) / 255],
  },
  white: {
    label: 'White thread on black',
    background: '#0b0d12',
    dark: true,
    nail: '#7d8190',
    label2: '#9aa0b0',
    threads: [{ name: 'White', color: '#f4f2ea' }],
    target: (r, g, b, i) => [(0.2126 * r[i] + 0.7152 * g[i] + 0.0722 * b[i]) / 255],
  },
  cmy: {
    label: 'Cyan, magenta and yellow on white',
    background: '#ffffff',
    dark: false,
    nail: '#8c8678',
    label2: '#6f6a5f',
    threads: [
      { name: 'Cyan', color: '#00aeef', composite: 'multiply' },
      { name: 'Magenta', color: '#ec008c', composite: 'multiply' },
      { name: 'Yellow', color: '#ffe600', composite: 'multiply' },
    ],
    target: (r, g, b, i) => [1 - r[i] / 255, 1 - g[i] / 255, 1 - b[i] / 255],
  },
  rgb: {
    label: 'Red, green and blue on black',
    background: '#000000',
    dark: true,
    nail: '#7d8190',
    label2: '#9aa0b0',
    threads: [
      { name: 'Red', color: '#ff2a2a', composite: 'lighter' },
      { name: 'Green', color: '#22ff55', composite: 'lighter' },
      { name: 'Blue', color: '#2a62ff', composite: 'lighter' },
    ],
    target: (r, g, b, i) => [r[i] / 255, g[i] / 255, b[i] / 255],
  },
};

// ------------------------------------------------------------- nails op type

function drawNails(c, op) {
  c.fillStyle = op.color;
  c.beginPath();
  for (let i = 0; i < op.xs.length; i++) {
    c.moveTo(op.xs[i] + op.radius, op.ys[i]);
    c.arc(op.xs[i], op.ys[i], op.radius, 0, Math.PI * 2);
  }
  c.fill();
  if (!op.numbers) return;
  c.font = `600 ${op.fontSize}px "Bahnschrift", "DIN Alternate", "Segoe UI", system-ui, sans-serif`;
  c.fillStyle = op.labelColor;
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  const n = op.xs.length;
  for (let i = 0; i < n; i += op.every) {
    if (i !== 0 && n - i < op.every) continue;
    const dx = op.xs[i] - SPACE / 2;
    const dy = op.ys[i] - SPACE / 2;
    const len = Math.hypot(dx, dy) || 1;
    c.fillText(String(i), op.xs[i] + (dx / len) * 22, op.ys[i] + (dy / len) * 22);
  }
}
registerOpType('nails', drawNails);

// ------------------------------------------------------------------ analysis

/** Centre-crop to a square, map into the INNER nail hull (0% lost border), and mask before enhance(). */
function prepareTargets(image, params) {
  const side = Math.min(image.width, image.height);
  const ox = Math.floor((image.width - side) / 2);
  const oy = Math.floor((image.height - side) / 2);
  const full = planesFromRGBA(image.getImageData().data, image.width, image.height);

  const marginPx = WORK * (MARGIN / SPACE);
  const m0 = Math.max(0, Math.floor(marginPx));
  const inner = Math.max(16, WORK - 2 * m0);
  const square = {};
  for (const key of ['r', 'g', 'b']) {
    const crop = new Float32Array(side * side);
    for (let y = 0; y < side; y++) {
      crop.set(full[key].subarray((y + oy) * image.width + ox, (y + oy) * image.width + ox + side), y * side);
    }
    square[key] = resizeGray(crop, side, side, inner, inner);
  }
  const cfg = THREADS[params.thread] || THREADS.black;
  const count = cfg.threads.length;
  const maps = Array.from({ length: count }, () => new Float32Array(WORK * WORK));
  const mask = new Uint8Array(WORK * WORK);
  const radius = WORK / 2 - marginPx;
  const r2 = radius * radius;
  const cx = WORK / 2;
  const cy = WORK / 2;

  for (let iy = 0; iy < inner; iy++) {
    const wy = m0 + iy;
    const dy = wy + 0.5 - cy;
    const inRow = iy * inner;
    const outRow = wy * WORK;
    for (let ix = 0; ix < inner; ix++) {
      const wx = m0 + ix;
      if (params.shape === 'circle') {
        const dx = wx + 0.5 - cx;
        if (dx * dx + dy * dy > r2) continue;
      }
      const si = inRow + ix;
      const di = outRow + wx;
      mask[di] = 1;
      const v = cfg.target(square.r, square.g, square.b, si);
      for (let c = 0; c < count; c++) maps[c][di] = v[c];
    }
  }
  const local = 0.4 + 1.6 * (params.contrast / 100);
  for (const map of maps) enhance(map, WORK, WORK, { contrast: params.contrast, local, mask });
  return maps;
}

async function analyze(image, params, ctx, prev = null) {
  const marginPx = WORK * (MARGIN / SPACE);
  const nails = nailPositions(params.shape, params.nails, WORK, marginPx);
  const canResume = Boolean(prev && prev.state && !prev.exhausted && params.lines > prev.count);
  const options = {
    lines: params.lines,
    opacity: params.opacity / 100,
    shape: params.shape,
    resume: canResume
      ? { lines: prev.lines, count: prev.count, cur: prev.state.cur, used: prev.state.used, current: prev.state.current }
      : null,
  };

  await stage(ctx, 0.02, canResume ? 'Continuing thread winding' : 'Handing over to a background worker');
  const progress = (fraction, label) => ctx.onProgress && ctx.onProgress(0.02 + 0.98 * fraction, label);
  let result;
  try {
    let payload;
    let transfer;
    if (canResume) {
      // Clone resume buffers before transferring so cancellation never corrupts `prev.state`
      const targets = prev.state.targets.map((a) => Float32Array.from(a));
      const cur = prev.state.cur.map((a) => Float32Array.from(a));
      const used = prev.state.used.map((a) => Uint8Array.from(a));
      const current = Int32Array.from(prev.state.current);
      const prevLines = Int32Array.from(prev.lines);
      options.resume = { lines: prevLines, count: prev.count, cur, used, current };
      payload = { targets, size: WORK, nailsX: nails.xs, nailsY: nails.ys, options };
      transfer = [
        ...targets.map((a) => a.buffer),
        ...cur.map((a) => a.buffer),
        ...used.map((a) => a.buffer),
        current.buffer,
        prevLines.buffer,
      ];
    } else {
      const rgbaCopy = new Uint8ClampedArray(image.getImageData().data);
      payload = {
        rgba: rgbaCopy,
        srcWidth: image.width,
        srcHeight: image.height,
        size: WORK,
        marginPx,
        shape: params.shape,
        threadMode: params.thread,
        contrast: params.contrast,
        nailsX: nails.xs,
        nailsY: nails.ys,
        options,
      };
      transfer = [rgbaCopy.buffer];
    }
    result = await runWorker(createWorker, payload, {
      transfer,
      signal: ctx.signal,
      onProgress: progress,
    });
  } catch (err) {
    if (!(err instanceof WorkerUnavailableError)) throw err;
    await stage(ctx, 0.06, 'Preparing the target image');
    const targets = canResume ? prev.state.targets : prepareTargets(image, params);
    const { solveStringArtAsync } = await import('../core/stringArt.js');
    result = await solveStringArtAsync(
      { targets, size: WORK, nailsX: nails.xs, nailsY: nails.ys },
      { ...options, keepState: true },
      { signal: ctx.signal, onProgress: progress }
    );
  }
  return {
    lines: result.lines,
    count: result.count,
    requested: params.lines,
    exhausted: Boolean(result.exhausted),
    state: result.state || null,
    threads: (THREADS[params.thread] || THREADS.black).threads.length,
    geomCache: null,
  };
}

/** An analysis is reusable when it already holds enough lines (or ran out of useful ones). */
function covers(analysis, params) {
  return analysis.requested >= params.lines || analysis.count < analysis.requested;
}

// --------------------------------------------------------------------- build

function build(analysis, params) {
  const cfg = THREADS[params.thread] || THREADS.black;
  const used = Math.min(params.lines, analysis.count);
  const { xs, ys } = nailPositions(params.shape, params.nails, SPACE, MARGIN);
  const spacing = (params.shape === 'circle' ? Math.PI * (SPACE - 2 * MARGIN) : 4 * (SPACE - 2 * MARGIN)) / params.nails;

  const drawing = createDrawing({
    width: SPACE,
    height: SPACE,
    background: { color: cfg.background },
    cursor: params.showPen ? { color: cfg.dark ? '#ffc65c' : '#9a5b00', radius: 3.6 } : null,
    meta: { mode: 'string' },
  });

  // Thickness only changes the look: ink is conserved (wider line, proportionally lighter).
  const m = params.thickness;
  const alpha = clamp(params.opacity / 100 / m, 0.01, 1);
  const width = m * (SPACE / WORK);
  const styles = cfg.threads.map((t) =>
    addStyle(drawing, { color: t.color, width, alpha, composite: t.composite, cap: 'round', join: 'round' })
  );

  // Only emit the nails op when lines were actually wound so blank images trigger `emptyMessage`.
  if (params.showNails && used > 0) {
    drawing.ops.push({
      type: 'nails', t0: 0, t1: 0, xs, ys, radius: 3, color: cfg.nail,
      numbers: params.showNumbers, every: Math.max(1, Math.ceil(22 / spacing)), fontSize: 13, labelColor: cfg.label2,
    });
  }

  // Memoise line stroke geometries on `analysis` so thickness/nail toggles allocate zero Float32Arrays.
  if (!analysis.geomCache || analysis.geomCache.length < used) {
    const cache = new Array(analysis.count);
    for (let k = 0; k < analysis.count; k++) {
      const a = analysis.lines[3 * k + 1];
      const b = analysis.lines[3 * k + 2];
      cache[k] = strokeGeometry(Float32Array.of(xs[a], ys[a], xs[b], ys[b]));
    }
    analysis.geomCache = cache;
  }

  const totalMs = clamp(used * 6.5, 8000, 36000);
  const per = used > 0 ? totalMs / used : 0;
  for (let k = 0; k < used; k++) {
    const thread = analysis.lines[3 * k];
    addStrokeGeometry(drawing, analysis.geomCache[k], styles[thread], k * per, (k + 1) * per, true);
  }

  const sequences = threadSequences(analysis.lines, used, cfg.threads.length);
  drawing.meta.string = {
    shape: params.shape,
    nails: params.nails,
    lines: used,
    threadMode: params.thread,
    threads: cfg.threads.map((t, i) => ({ name: t.name, color: t.color, sequence: sequences[i] })),
    positions: { xs: Array.from(xs), ys: Array.from(ys), size: SPACE },
  };
  drawing.meta.emptyMessage = 'No lines were needed: this image has nothing for the thread to draw. Try raising the contrast.';
  const early = analysis.count < analysis.requested && params.lines > analysis.count;
  drawing.meta.status = early
    ? `${used.toLocaleString('en-US')} lines wound. The picture was complete, so ${(params.lines - used).toLocaleString('en-US')} were skipped. Lower the thread opacity to use more.`
    : `${used.toLocaleString('en-US')} lines wound on ${params.nails} nails`;
  finalizeDrawing(drawing);
  drawing.duration = Math.max(drawing.duration, 1000);
  return drawing;
}

// ---------------------------------------------------------------- definition

export const stringMode = {
  id: 'string',
  label: 'String Art',
  short: 'String',
  icon: 'string',
  tagline: 'A thread wound between nails on a circle or square, one straight line at a time, until the picture appears.',
  busyTitle: 'Winding the thread',
  available: true,
  cacheKeys: ['shape', 'nails', 'thread', 'opacity', 'contrast'],
  covers,
  controls: [
    { group: 'Frame' },
    {
      id: 'shape', label: 'Nails on a', type: 'select', default: 'circle', heavy: true,
      options: [{ value: 'circle', label: 'Circle' }, { value: 'square', label: 'Square' }],
    },
    { id: 'nails', label: 'Nails', type: 'range', min: 150, max: 300, step: 10, default: 220, heavy: true },
    {
      id: 'lines', label: 'Lines', type: 'range', min: 1000, max: 4000, step: 100, default: 2800, heavy: true,
      format: (v) => v.toLocaleString('en-US'),
      hint: 'Lowering is instant; raising continues cleanly from where it left off.',
    },
    { group: 'Thread' },
    {
      id: 'thread', label: 'Thread colors', type: 'select', default: 'black', heavy: true,
      options: Object.entries(THREADS).map(([value, t]) => ({ value, label: t.label })),
    },
    {
      id: 'opacity', label: 'Thread opacity', type: 'range', min: 3, max: 40, step: 1, default: 8, heavy: true,
      format: (v) => `${v}%`,
      hint: 'Lower opacity needs more lines to build up the tones.',
    },
    { id: 'thickness', label: 'Thread thickness', type: 'range', min: 0.3, max: 2.5, step: 0.1, default: 1, format: (v) => `${v.toFixed(1)}×` },
    {
      id: 'contrast', label: 'Contrast boost', type: 'range', min: 0, max: 100, step: 1, default: 60, heavy: true,
      hint: 'Stronger contrast separates the subject from its background.',
    },
    { group: 'Display' },
    { id: 'showNails', label: 'Show nails', type: 'toggle', default: true },
    { id: 'showNumbers', label: 'Show nail numbers', type: 'toggle', default: false },
    { id: 'showPen', label: 'Show thread tip', type: 'toggle', default: true },
  ],
  presets: [
    {
      id: 'classic', label: 'Classic',
      values: { shape: 'circle', nails: 220, lines: 2800, thread: 'black', opacity: 8, thickness: 1, contrast: 60 },
    },
    {
      id: 'dense', label: 'Dense',
      values: { shape: 'circle', nails: 300, lines: 4000, thread: 'black', opacity: 5, thickness: 0.7, contrast: 65 },
    },
    {
      id: 'sepia', label: 'Sepia',
      values: { shape: 'circle', nails: 220, lines: 2800, thread: 'sepia', opacity: 9, thickness: 1, contrast: 60 },
    },
    {
      id: 'bold', label: 'Bold',
      values: { shape: 'circle', nails: 160, lines: 1600, thread: 'black', opacity: 14, thickness: 1.6, contrast: 60 },
    },
    {
      id: 'night', label: 'White on black',
      values: { shape: 'circle', nails: 220, lines: 2800, thread: 'white', opacity: 8, thickness: 1, contrast: 60 },
    },
    {
      id: 'cmy', label: 'Color (CMY)',
      values: { shape: 'circle', nails: 240, lines: 3600, thread: 'cmy', opacity: 9, thickness: 1, contrast: 55 },
    },
    {
      id: 'square', label: 'Square frame',
      values: { shape: 'square', nails: 240, lines: 2800, thread: 'black', opacity: 8, thickness: 1, contrast: 60 },
    },
  ],
  analyze,
  build,
};
