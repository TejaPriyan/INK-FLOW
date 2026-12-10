/**
 * One-Line Art: one unbroken line that never lifts, shaded by how closely it winds.
 *
 * Upgrades:
 *   - Zero Vite bundle leak (imports `buildDensity` from `core/tone.js`)
 *   - All pixel preprocessing (grayscale, resize, blur, density) runs inside `tsp.worker.js`
 *   - Cancellable cooperative fallback via `solveStippleTourAsync`
 *   - Separate (scaleX, scaleY) mapping + memoised chunked Catmull-Rom spline cache
 *     (instant thickness, colour, background, and line-style edits)
 *   - New line finishes: Crisp ink, Layered ink (translucent overlaps), and Neon glow
 */
import { stage } from '../core/job.js';
import { toGrayscale, resizeGray } from '../core/grayscale.js';
import { gaussianBlur } from '../core/blur.js';
import { buildDensity } from '../core/tone.js';
import { catmullRom } from '../core/spline.js';
import { drawingSize } from '../core/loadImage.js';
import { createDrawing, addStyle, addChunkedPath, buildPathChunks, finalizeDrawing } from '../engine/drawOps.js';
import { runWorker, WorkerUnavailableError } from '../workers/client.js';

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

const createWorker = () => new Worker(new URL('../workers/tsp.worker.js', import.meta.url), { type: 'module' });

const LINE_STYLES = {
  solid: { label: 'Crisp ink / wire' },
  translucent: { label: 'Layered translucent ink' },
  glow: { label: 'Luminous glow' },
};

function luminance(hex) {
  const n = parseInt(hex.slice(1), 16);
  return (0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255;
}

// ------------------------------------------------------------------ analysis

const densityOptions = (params) => ({ tone: params.tone, contrast: params.contrast, local: (params.emphasis / 100) * 3 });

async function analyze(image, params, ctx) {
  const mapLong = clamp(Math.round(Math.sqrt(params.dots) * 7), 360, 800);
  const k = Math.min(1, mapLong / Math.max(image.width, image.height));
  const mw = Math.max(32, Math.round(image.width * k));
  const mh = Math.max(32, Math.round(image.height * k));

  const options = { count: params.dots, iterations: 14, seed: 1, K: 16 };
  const dOpts = densityOptions(params);
  await stage(ctx, 0.02, 'Handing over to a background worker');
  const progress = (fraction, label) => ctx.onProgress && ctx.onProgress(0.02 + 0.98 * fraction, label);

  let result;
  try {
    const rgbaCopy = new Uint8ClampedArray(image.getImageData().data);
    result = await runWorker(
      createWorker,
      { rgba: rgbaCopy, srcWidth: image.width, srcHeight: image.height, width: mw, height: mh, densityOptions: dOpts, options },
      {
        transfer: [rgbaCopy.buffer],
        signal: ctx.signal,
        onProgress: progress,
      }
    );
  } catch (err) {
    if (!(err instanceof WorkerUnavailableError)) throw err;
    await stage(ctx, 0.06, 'Measuring tones');
    let gray = toGrayscale(image.getImageData().data, image.width, image.height);
    if (mw !== image.width || mh !== image.height) gray = resizeGray(gray, image.width, image.height, mw, mh);
    gray = gaussianBlur(gray, mw, mh, 0.9);
    const density = buildDensity(gray, mw, mh, dOpts);
    const { solveStippleTourAsync } = await import('../core/stippleTour.js');
    result = await solveStippleTourAsync({ density, width: mw, height: mh }, options, {
      signal: ctx.signal,
      onProgress: progress,
    });
  }
  return { width: mw, height: mh, xy: result.xy, order: result.order, cache: new Map() };
}

// --------------------------------------------------------------------- build

/** Memoise the smoothed chunked path by (scaleX, scaleY, smoothness, spacing). */
function cachedChunks(analysis, sx, sy, smoothness, spacing) {
  const key = `${sx.toFixed(4)}|${sy.toFixed(4)}|${smoothness}|${spacing.toFixed(2)}`;
  if (!analysis.cache) analysis.cache = new Map();
  let built = analysis.cache.get(key);
  if (built) return built;
  const count = analysis.order.length;
  const ordered = new Float32Array(count * 2);
  for (let q = 0; q < count; q++) {
    const i = analysis.order[q];
    ordered[2 * q] = analysis.xy[2 * i] * sx;
    ordered[2 * q + 1] = analysis.xy[2 * i + 1] * sy;
  }
  const path = catmullRom(ordered, { smoothness: smoothness / 100, spacing });
  built = buildPathChunks(path, 96);
  analysis.cache.clear();
  analysis.cache.set(key, built);
  return built;
}

function build(analysis, params, { image }) {
  const size = drawingSize(image.width, image.height);
  const unit = Math.max(size.width, size.height) / 1000;
  const sx = size.width / analysis.width;
  const sy = size.height / analysis.height;
  const dark = luminance(params.background) < 0.4;
  const lineStyle = LINE_STYLES[params.lineStyle] ? params.lineStyle : 'solid';

  const drawing = createDrawing({
    width: size.width,
    height: size.height,
    background: { color: params.background },
    cursor: params.showPen ? { color: dark ? '#4fe3c1' : '#00796b', radius: 3.4 * unit } : null,
    meta: {
      mode: 'oneline',
      dots: analysis.order.length,
      status: `One unbroken line through ${analysis.order.length.toLocaleString('en-US')} dots`,
      emptyMessage: 'No dots were placed: this image is blank for the current "Draw more line in" setting. Try the other tone.',
    },
  });

  const count = analysis.order.length;
  if (count > 1) {
    const prebuilt = cachedChunks(analysis, sx, sy, params.smoothness, Math.max(1.5, 2.5 * unit));
    const width = Math.max(0.2, params.thickness * unit);
    const totalMs = clamp(count * 1.7, 9000, 38000);
    if (lineStyle === 'glow') {
      const halo = addStyle(drawing, {
        color: params.lineColor,
        width: width * 3.4,
        alpha: 0.22,
        composite: dark ? 'lighter' : 'source-over',
        cap: 'round',
        join: 'round',
      });
      const core = addStyle(drawing, { color: params.lineColor, width, cap: 'round', join: 'round' });
      // Add halo chunks as non-primary pass aligned with core chunks
      const { chunks, totalLen } = prebuilt;
      const total = totalLen || 1;
      let travelled = 0;
      for (let i = 0; i < chunks.length; i++) {
        const g = chunks[i];
        const a = (travelled / total) * totalMs;
        travelled += g.len;
        const b = i === chunks.length - 1 ? totalMs : (travelled / total) * totalMs;
        drawing.ops.push({ type: 'stroke', t0: a, t1: b, style: halo, pts: g.pts, cum: g.cum, len: g.len, primary: false });
        drawing.ops.push({ type: 'stroke', t0: a, t1: b, style: core, pts: g.pts, cum: g.cum, len: g.len, primary: true });
      }
    } else {
      const style = addStyle(drawing, {
        color: params.lineColor,
        width,
        alpha: lineStyle === 'translucent' ? 0.65 : undefined,
        cap: 'round',
        join: 'round',
      });
      addChunkedPath(drawing, null, style, 0, totalMs, 96, prebuilt);
    }
  }
  finalizeDrawing(drawing);
  drawing.duration = Math.max(drawing.duration, 1000);
  return drawing;
}

// ---------------------------------------------------------------- definition

export const onelineMode = {
  id: 'oneline',
  label: 'One-Line',
  short: 'One-Line',
  icon: 'squiggle',
  tagline: 'One continuous line that never lifts. The closer it winds, the stronger the tone.',
  busyTitle: 'Routing one continuous line',
  available: true,
  controls: [
    { group: 'Dots' },
    {
      id: 'dots', label: 'Dot count', type: 'range', min: 2000, max: 20000, step: 500, default: 12000, heavy: true,
      format: (v) => v.toLocaleString('en-US'),
      hint: 'More dots means finer detail and a longer line to draw.',
    },
    {
      id: 'contrast', label: 'Contrast', type: 'range', min: 0, max: 100, step: 1, default: 85, heavy: true,
      hint: 'Pushes mid-tones towards empty or dense.',
    },
    {
      id: 'emphasis', label: 'Feature emphasis', type: 'range', min: 0, max: 100, step: 1, default: 65, heavy: true,
      format: (v) => `${v}%`,
      hint: 'Gives small features like eyes and lettering extra dots.',
    },
    {
      id: 'tone', label: 'Draw more line in', type: 'select', default: 'dark', heavy: true,
      options: [{ value: 'dark', label: 'Dark areas (ink on paper)' }, { value: 'light', label: 'Light areas (light on dark)' }],
    },
    { group: 'Line' },
    {
      id: 'lineStyle', label: 'Line finish', type: 'select', default: 'solid',
      options: Object.entries(LINE_STYLES).map(([value, v]) => ({ value, label: v.label })),
    },
    {
      id: 'thickness', label: 'Line thickness', type: 'range', min: 0.3, max: 4, step: 0.1, default: 0.9,
      format: (v) => `${v.toFixed(1)} px`,
    },
    {
      id: 'smoothness', label: 'Smoothness', type: 'range', min: 0, max: 100, step: 1, default: 70,
      format: (v) => `${v}%`,
      hint: '0% joins the dots with straight segments, 100% with flowing curves.',
    },
    { id: 'lineColor', label: 'Line color', type: 'color', default: '#141826' },
    { id: 'background', label: 'Background color', type: 'color', default: '#fbf9f3' },
    { id: 'showPen', label: 'Show pen tip', type: 'toggle', default: true },
  ],
  presets: [
    {
      id: 'ink', label: 'Ink',
      values: { dots: 12000, contrast: 85, emphasis: 65, tone: 'dark', lineStyle: 'solid', thickness: 0.9, smoothness: 70, lineColor: '#141826', background: '#fbf9f3' },
    },
    {
      id: 'fine', label: 'Fine wire',
      values: { dots: 20000, contrast: 85, emphasis: 65, tone: 'dark', lineStyle: 'translucent', thickness: 0.5, smoothness: 85, lineColor: '#1b2a4a', background: '#fbf9f3' },
    },
    {
      id: 'bold', label: 'Bold',
      values: { dots: 5000, contrast: 85, emphasis: 45, tone: 'dark', lineStyle: 'solid', thickness: 2.4, smoothness: 100, lineColor: '#141826', background: '#fbf9f3' },
    },
    {
      id: 'chalk', label: 'Chalk',
      values: { dots: 12000, contrast: 80, emphasis: 65, tone: 'light', lineStyle: 'solid', thickness: 1.1, smoothness: 70, lineColor: '#f3f0e6', background: '#25322d' },
    },
    {
      id: 'neon', label: 'Neon',
      values: { dots: 12000, contrast: 80, emphasis: 65, tone: 'light', lineStyle: 'glow', thickness: 1.0, smoothness: 80, lineColor: '#5ff5e6', background: '#0c1020' },
    },
    {
      id: 'gold', label: 'Gold wire',
      values: { dots: 14000, contrast: 85, emphasis: 65, tone: 'light', lineStyle: 'glow', thickness: 0.8, smoothness: 80, lineColor: '#f4c763', background: '#141219' },
    },
  ],
  analyze,
  build,
};
