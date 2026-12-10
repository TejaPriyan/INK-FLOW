/**
 * Whiteboard Doodle (Upgraded): a hand with a marker draws the outline on a whiteboard,
 * then the original colours fade, wipe, or bloom radially underneath the lines.
 *
 * Upgrades:
 *   - Explicit `cacheKeys` shared safely with Sketch Replay
 *   - Separate (scaleX, scaleY) alignment so the marker outline matches the revealed photo exactly
 *   - Clean hand exit off-stage + `cursor.hideAfter` so the hand never clips narrow borders during reveal
 *   - Empty-image guard so `emptyMessage` actually fires when no edges exist
 *   - Memoised wobbled geometries + new Radial bloom reveal + inclusive hand styles
 */
import { sketchMode, resampledStrokes, wobble } from './sketch.js';
import { polylineLength } from '../core/simplify.js';
import { createNoise2D } from '../core/noise.js';
import { drawingSize } from '../core/loadImage.js';
import { createDrawing, addStyle, addStroke, addStrokeGeometry, strokeGeometry, finalizeDrawing } from '../engine/drawOps.js';
import { registerOpType, registerCursorType } from '../engine/renderer.js';
import { drawHandCursor, HAND_STYLES } from '../engine/sprites.js';

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

registerCursorType('hand', drawHandCursor);

/**
 * Colour reveal: multiplies the photo onto the board so dark marker lines stay crisp on top.
 * Supports `fade`, `wipe` (left-to-right), and `radial` (centre-out bloom).
 */
function drawReveal(c, op, style, progress) {
  if (progress <= 0) return;
  c.save();
  if (op.mode === 'wipe') {
    c.beginPath();
    c.rect(0, 0, op.w * progress, op.h);
    c.clip();
  } else if (op.mode === 'radial') {
    const r = Math.hypot(op.w, op.h) * 0.55 * progress;
    c.beginPath();
    c.arc(op.w * 0.5, op.h * 0.5, r, 0, Math.PI * 2);
    c.clip();
  } else {
    c.globalAlpha = progress;
  }
  c.globalCompositeOperation = 'multiply';
  c.drawImage(op.source, 0, 0, op.w, op.h);
  c.restore();
}
registerOpType('reveal', drawReveal);

const BOARDS = {
  smudged: { label: 'Used whiteboard', texture: 'whiteboard-smudged' },
  clean: { label: 'Clean whiteboard', texture: null },
  grid: { label: 'Graph paper board', texture: 'whiteboard-grid' },
};

// --------------------------------------------------------------------- build

function whiteboardGeometries(analysis, size, unit, wobbleAmt) {
  const sx = size.width / analysis.width;
  const sy = size.height / analysis.height;
  const key = `wb|${sx.toFixed(4)}|${sy.toFixed(4)}|${wobbleAmt.toFixed(2)}`;
  if (!analysis.wobbleCache) analysis.wobbleCache = new Map();
  let cached = analysis.wobbleCache.get(key);
  if (cached) return cached;

  const strokes = resampledStrokes(analysis, sx, sy, Math.max(1.5, 2.6 * unit));
  const noise = createNoise2D(5);
  const lengths = new Float32Array(strokes.length);
  let total = 0;
  const geoms = strokes.map((base, i) => {
    const len = polylineLength(base);
    lengths[i] = len;
    total += len;
    return strokeGeometry(wobble(base, wobbleAmt * unit, 0, 0, noise, unit));
  });
  cached = { strokes, lengths, total, geoms };
  analysis.wobbleCache.set(key, cached);
  return cached;
}

function build(analysis, params, { image }) {
  const size = drawingSize(image.width, image.height);
  const unit = Math.max(size.width, size.height) / 1000;
  const board = BOARDS[params.board] || BOARDS.smudged;

  const drawing = createDrawing({
    width: size.width,
    height: size.height,
    background: {
      color: '#f8f9fb',
      texture: board.texture || undefined,
      vignette: 0.07,
      vignetteColor: '30,50,90',
    },
    cursor: null,
    meta: {
      mode: 'whiteboard',
      strokes: analysis.strokes.length,
      status: `${analysis.strokes.length.toLocaleString('en-US')} marker strokes, then the colours`,
      emptyMessage: 'No edges found. Try lowering the edge threshold.',
    },
  });

  if (analysis.strokes.length === 0) {
    finalizeDrawing(drawing);
    drawing.duration = 1000;
    return drawing;
  }

  const ink = addStyle(drawing, { color: params.markerColor, width: Math.max(0.8, params.lineWidth * unit), cap: 'round', join: 'round' });
  const invisible = addStyle(drawing, { color: '#000000', width: 1, alpha: 0 });

  const wobbleAmt = params.wobble == null ? 1.1 : params.wobble;
  const { strokes, lengths, total, geoms } = whiteboardGeometries(analysis, size, unit, wobbleAmt);
  const outlineMs = clamp((total / unit) * 0.3, 7000, 30000);
  const speed = total > 0 ? total / (outlineMs * 0.9) : 1;

  let t = 0;
  let prev = null;
  let last = [size.width * 0.5, size.height * 0.5];
  for (let i = 0; i < strokes.length; i++) {
    const base = strokes[i];
    if (prev) t += clamp(Math.hypot(base[0] - prev[0], base[1] - prev[1]) / (speed * 5), 0, 140);
    const duration = Math.max(4, lengths[i] / speed);
    const g = geoms[i];
    addStrokeGeometry(drawing, g, ink, t, t + duration, true);
    t += duration;
    prev = [base[base.length - 2], base[base.length - 1]];
    last = [g.pts[g.pts.length - 2], g.pts[g.pts.length - 1]];
  }

  // The hand glides completely clear of even narrow vertical boards, then hides during reveal.
  const exitMs = 800;
  const exitStart = t + 30;
  const exitEnd = exitStart + exitMs;
  const exitX = size.width + Math.max(260 * unit, size.width * 0.35);
  addStroke(drawing, Float32Array.of(last[0], last[1], exitX, size.height * 0.85), invisible, exitStart, exitEnd, true);

  drawing.cursor = params.showHand
    ? { kind: 'hand', style: params.hand, color: params.markerColor, scale: unit * 0.95, hideAfter: exitEnd }
    : null;

  const revealStart = t + 350;
  const revealMs = 3400;
  drawing.ops.push({
    type: 'reveal', t0: revealStart, t1: revealStart + revealMs, mode: params.fill, source: image.canvas, w: size.width, h: size.height,
  });
  finalizeDrawing(drawing);
  drawing.duration = Math.max(drawing.duration, revealStart + revealMs) + 900;
  return drawing;
}

// ---------------------------------------------------------------- definition

export const whiteboardMode = {
  id: 'whiteboard',
  label: 'Whiteboard',
  short: 'Whiteboard',
  icon: 'board',
  tagline: 'A hand with a marker doodles the outline on a whiteboard, then the real colours fade, wipe, or bloom in.',
  busyTitle: 'Tracing the outline',
  available: true,
  analysisId: 'sketch',
  cacheKeys: ['detail', 'edgeThreshold'],
  controls: [
    { group: 'Outline' },
    {
      id: 'detail', label: 'Detail level', type: 'range', min: 0, max: 100, step: 1, default: 60, heavy: true,
      hint: 'Low is bold and simple. High traces fine lines but takes longer.',
    },
    {
      id: 'edgeThreshold', label: 'Edge threshold', type: 'range', min: 0, max: 100, step: 1, default: 40, heavy: true,
      hint: 'Raise it to keep only the strongest edges.',
    },
    { id: 'lineWidth', label: 'Marker thickness', type: 'range', min: 1, max: 10, step: 0.1, default: 3.4, format: (v) => `${v.toFixed(1)} px` },
    {
      id: 'wobble', label: 'Hand wobble', type: 'range', min: 0, max: 6, step: 0.1, default: 1.1,
      format: (v) => v.toFixed(1),
    },
    { group: 'Hand and marker' },
    {
      id: 'hand', label: 'Hand style', type: 'select', default: 'skin',
      options: Object.entries(HAND_STYLES).map(([value, h]) => ({ value, label: h.label })),
    },
    { id: 'markerColor', label: 'Marker color', type: 'color', default: '#1d2430' },
    { id: 'showHand', label: 'Show the hand', type: 'toggle', default: true },
    { group: 'Board and colour' },
    {
      id: 'board', label: 'Board texture', type: 'select', default: 'smudged',
      options: Object.entries(BOARDS).map(([value, b]) => ({ value, label: b.label })),
    },
    {
      id: 'fill', label: 'Color fill', type: 'select', default: 'fade',
      options: [
        { value: 'fade', label: 'Fade in' },
        { value: 'wipe', label: 'Wipe left to right' },
        { value: 'radial', label: 'Radial bloom' },
      ],
    },
  ],
  presets: [
    {
      id: 'classic', label: 'Classic',
      values: { hand: 'skin', markerColor: '#1d2430', board: 'smudged', fill: 'fade', lineWidth: 3.4, wobble: 1.1 },
    },
    {
      id: 'blue', label: 'Blue marker',
      values: { hand: 'warm', markerColor: '#1f4fd8', board: 'clean', fill: 'wipe', lineWidth: 3.4, wobble: 1.0 },
    },
    {
      id: 'glove', label: 'Cartoon glove',
      values: { hand: 'glove', markerColor: '#c62f2f', board: 'grid', fill: 'wipe', lineWidth: 4.2, wobble: 1.4 },
    },
    {
      id: 'bloom', label: 'Colour bloom',
      values: { hand: 'deep', markerColor: '#1c7a4c', board: 'smudged', fill: 'radial', lineWidth: 3.8, wobble: 1.1 },
    },
  ],
  analyze: (image, params, ctx) => sketchMode.analyze(image, params, ctx),
  build,
};
