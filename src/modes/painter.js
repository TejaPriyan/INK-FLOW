/**
 * Painter (Real Fine-Art Studio Edition): repaints the image with curved contour-following
 * strokes across 7 fast artistic mediums:
 *   - Alla Prima Oil, Bristle Brush (multi-filament hairs), Heavy Impasto, Palette Knife,
 *     Watercolor Wash, Matte Gouache, and Soft Pastel (zero-freeze velvety chalk!)
 *
 * Studio features:
 *   - Optional Charcoal Underdrawing laid down BEFORE paint (plus crisp ink finish on Watercolor)
 *   - Live animated Artist Paintbrush cursor dipped dynamically into each stroke's paint colour
 *   - Instant Studio Color Harmony glazing (Natural, Warm Rembrandt, Cool Nordic, Vivid, Muted)
 *   - 6 canvas & fine-art paper surfaces with scale-invariant tactile overlays
 *   - Zero Vite bundle leak & zero per-style grain CanvasPattern thrashing (instant 60 fps!)
 */
import { stage } from '../core/job.js';
import { planesFromRGBA, resizeGray } from '../core/grayscale.js';
import { unpackLayers, unpackUnderdrawing } from '../core/painterCodec.js';
import { chaikinOpen } from '../core/simplify.js';
import { createNoise2D, mulberry32 } from '../core/noise.js';
import { drawingSize } from '../core/loadImage.js';
import { createDrawing, addStyle, addStrokeGeometry, strokeGeometry, finalizeDrawing } from '../engine/drawOps.js';
import { registerCursorType } from '../engine/renderer.js';
import { drawBrushCursor } from '../engine/sprites.js';
import { runWorker, WorkerUnavailableError } from '../workers/client.js';

registerCursorType('brush', drawBrushCursor);

const ANALYSIS_LONG_SIDE = 800;
const lerp = (a, b, t) => a + (b - a) * t;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

const createWorker = () => new Worker(new URL('../workers/paint.worker.js', import.meta.url), { type: 'module' });

const CANVASES = {
  cream: { label: 'Cream canvas', color: '#f4efe4', overlay: 'weave' },
  white: { label: 'White canvas', color: '#ffffff', overlay: 'weave' },
  linen: { label: 'Raw linen', color: '#e8dfce', overlay: 'linen' },
  watercolor: { label: 'Cold-press paper', color: '#faf7f0', overlay: 'watercolor' },
  charcoal: { label: 'Charcoal canvas', color: '#2b2d33', overlay: 'weave' },
  midnight: { label: 'Deep indigo', color: '#192030', overlay: 'linen' },
};

const BRUSH_STYLES = {
  oil: {
    label: 'Alla Prima oil',
    alpha: 1,
    composite: 'source-over',
    cap: 'round',
    join: 'round',
    mode: 'oil',
    overlayOverride: null,
  },
  bristle: {
    label: 'Bristle brush',
    alpha: 0.94,
    composite: 'source-over',
    cap: 'round',
    join: 'round',
    mode: 'bristle',
    overlayOverride: 'linen',
  },
  impasto: {
    label: 'Heavy impasto',
    alpha: 1,
    composite: 'source-over',
    cap: 'round',
    join: 'round',
    mode: 'impasto',
    overlayOverride: 'weave',
  },
  knife: {
    label: 'Palette knife',
    alpha: 1,
    composite: 'source-over',
    cap: 'butt',
    join: 'miter',
    mode: 'knife',
    overlayOverride: 'weave',
  },
  watercolor: {
    label: 'Watercolor wash',
    alpha: 0.52,
    composite: 'multiply',
    cap: 'round',
    join: 'round',
    mode: 'watercolor',
    overlayOverride: 'watercolor',
  },
  gouache: {
    label: 'Matte gouache',
    alpha: 0.96,
    composite: 'source-over',
    cap: 'round',
    join: 'round',
    mode: 'gouache',
    overlayOverride: null,
  },
  pastel: {
    label: 'Soft pastel',
    alpha: 0.84,
    composite: 'source-over',
    cap: 'round',
    join: 'round',
    mode: 'pastel',
    overlayOverride: 'pastel-paper',
  },
};

const PALETTE_MOODS = {
  natural: { label: 'Natural photo' },
  warm: { label: 'Golden Rembrandt' },
  cool: { label: 'Nordic twilight' },
  vivid: { label: 'Impressionist vivid' },
  muted: { label: 'Old Master muted' },
};

/** Rounded 5-bit quantisation that preserves exact 0 (#00) and 255 (#ff) pure whites. */
const quant = (v) => {
  const q = Math.round(clamp(v, 0, 255) / 8) * 8;
  return q > 255 ? 255 : q;
};

const hex = (r, g, b) => `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`;

/** Apply artistic studio colour harmony / glazing temperature to an RGB colour. */
function applyMood(r, g, b, mood) {
  if (!mood || mood === 'natural') return [r, g, b];
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  if (mood === 'warm') {
    // Warm sunlit highlights (+ochre/gold), slightly cooler deep umber shadows
    const hi = lum / 255;
    return [
      clamp(r + 14 * hi + 4, 0, 255),
      clamp(g + 5 * hi, 0, 255),
      clamp(b - 14 * (0.3 + 0.7 * hi), 0, 255),
    ];
  }
  if (mood === 'cool') {
    const sh = 1 - lum / 255;
    return [
      clamp(r - 12 * sh - 3, 0, 255),
      clamp(g + 3, 0, 255),
      clamp(b + 18 * (0.4 + 0.6 * sh), 0, 255),
    ];
  }
  if (mood === 'vivid') {
    // Impressionist saturation lift
    return [
      clamp(lum + (r - lum) * 1.32, 0, 255),
      clamp(lum + (g - lum) * 1.32, 0, 255),
      clamp(lum + (b - lum) * 1.32, 0, 255),
    ];
  }
  if (mood === 'muted') {
    // Classical muted studio palette with warm parchment undertone
    return [
      clamp(lum * 0.34 + r * 0.66 + 6, 0, 255),
      clamp(lum * 0.34 + g * 0.66 + 2, 0, 255),
      clamp(lum * 0.34 + b * 0.66 - 6, 0, 255),
    ];
  }
  return [r, g, b];
}

// ------------------------------------------------------------------ analysis

function analysisPlanes(image, aw, ah) {
  const full = planesFromRGBA(image.getImageData().data, image.width, image.height);
  return {
    r: resizeGray(full.r, image.width, image.height, aw, ah),
    g: resizeGray(full.g, image.width, image.height, aw, ah),
    b: resizeGray(full.b, image.width, image.height, aw, ah),
  };
}

async function analyze(image, params, ctx) {
  const long = Math.max(image.width, image.height);
  const k = Math.min(1, ANALYSIS_LONG_SIDE / long);
  const aw = Math.max(32, Math.round(image.width * k));
  const ah = Math.max(32, Math.round(image.height * k));
  const unit = Math.max(aw, ah) / 1000;

  const rMax = Math.max(1.5, (params.brushMax / 2) * unit);
  const rMin = clamp((params.brushMin / 2) * unit, 0.8, rMax * 0.9);
  const count = Math.max(1, Math.round(params.layers));
  const radii = [];
  for (let i = 0; i < count; i++) radii.push(count === 1 ? rMax : rMax * Math.pow(rMin / rMax, i / (count - 1)));
  const options = {
    radii,
    threshold: lerp(70, 12, params.detail / 100),
    maxSteps: Math.round(params.strokeLength),
    curvature: 0.58,
    colorDrift: lerp(96, 48, params.detail / 100),
    background: [244, 239, 228],
    seed: 1,
  };

  await stage(ctx, 0.02, 'Handing over to a background worker');
  const progress = (fraction, label) => ctx.onProgress && ctx.onProgress(0.02 + 0.98 * fraction, label);
  let layers;
  let underdrawing = [];
  try {
    const rgbaCopy = new Uint8ClampedArray(image.getImageData().data);
    const done = await runWorker(
      createWorker,
      { rgba: rgbaCopy, srcWidth: image.width, srcHeight: image.height, width: aw, height: ah, options },
      {
        transfer: [rgbaCopy.buffer],
        signal: ctx.signal,
        onProgress: progress,
      }
    );
    layers = unpackLayers(done.packed);
    underdrawing = unpackUnderdrawing(done.underdrawing);
  } catch (err) {
    if (!(err instanceof WorkerUnavailableError)) throw err;
    await stage(ctx, 0.05, 'Painting (this browser has no background workers)');
    const { paintImage, extractUnderdrawing } = await import('../core/painter.js');
    const planes = analysisPlanes(image, aw, ah);
    layers = (await paintImage(planes, aw, ah, options, { signal: ctx.signal, onProgress: progress })).layers;
    underdrawing = extractUnderdrawing(planes, aw, ah);
  }
  return { width: aw, height: ah, layers, underdrawing, cache: new Map() };
}

// --------------------------------------------------------------------- build

/**
 * Smoothed, wobbled stroke geometry in drawing space plus each stroke's random factors.
 * Memoised per (scaleX, scaleY, randomness) using fast typed-array Chaikin smoothing.
 */
function strokeSet(analysis, scaleX, scaleY, randomness) {
  if (!analysis.cache) analysis.cache = new Map();
  const key = `${scaleX.toFixed(4)}|${scaleY.toFixed(4)}|${randomness}`;
  let cached = analysis.cache.get(key);
  if (cached) return cached;
  const noise = createNoise2D(21);
  const rand = mulberry32(99);
  const amount = randomness / 100;
  const avgScale = (scaleX + scaleY) * 0.5;
  const layers = analysis.layers.map((layer) => {
    const radius = layer.radius * avgScale;
    const f = 1 / (8 * Math.max(radius, 1));
    return {
      radius,
      strokes: layer.strokes.map((s) => {
        let pts = new Float32Array(s.pts.length);
        for (let i = 0; i < pts.length; i += 2) {
          const x = s.pts[i] * scaleX;
          const y = s.pts[i + 1] * scaleY;
          pts[i] = x + noise(x * f, y * f) * radius * 0.5 * amount;
          pts[i + 1] = y + noise(x * f + 31.7, y * f + 8.2) * radius * 0.5 * amount;
        }
        if (pts.length >= 6) pts = chaikinOpen(pts, 1);
        return {
          geometry: strokeGeometry(pts),
          color: s.color,
          widthJitter: rand() * 2 - 1,
          lightJitter: rand() * 2 - 1,
          tint: [rand() * 2 - 1, rand() * 2 - 1, rand() * 2 - 1],
        };
      }),
    };
  });

  // Scale underdrawing contours once alongside stroke layers
  const under = (analysis.underdrawing || []).map((src) => {
    const pts = new Float32Array(src.length);
    for (let i = 0; i < src.length; i += 2) {
      pts[i] = src[i] * scaleX;
      pts[i + 1] = src[i + 1] * scaleY;
    }
    return strokeGeometry(pts);
  });

  cached = { layers, under };
  analysis.cache.clear();
  analysis.cache.set(key, cached);
  return cached;
}

/** Shift stroke geometry by a constant (dx, dy) for impasto ridges & knife edges. */
function offsetGeometry(geom, dx, dy) {
  const src = geom.pts;
  const pts = new Float32Array(src.length);
  for (let i = 0; i < src.length; i += 2) {
    pts[i] = src[i] + dx;
    pts[i + 1] = src[i + 1] + dy;
  }
  return { pts, cum: geom.cum, len: geom.len };
}

/** Offset stroke geometry perpendicular to the stroke tangent (for individual brush bristles). */
function normalOffsetGeometry(geom, dist) {
  const src = geom.pts;
  const n = src.length >> 1;
  if (n < 2) return offsetGeometry(geom, dist, 0);
  const pts = new Float32Array(src.length);
  for (let i = 0; i < n; i++) {
    const prev = i > 0 ? i - 1 : 0;
    const next = i < n - 1 ? i + 1 : n - 1;
    const tx = src[2 * next] - src[2 * prev];
    const ty = src[2 * next + 1] - src[2 * prev + 1];
    const m = Math.hypot(tx, ty) || 1;
    const nx = -ty / m;
    const ny = tx / m;
    pts[2 * i] = src[2 * i] + nx * dist;
    pts[2 * i + 1] = src[2 * i + 1] + ny * dist;
  }
  return { pts, cum: geom.cum, len: geom.len };
}

function build(analysis, params, { image }) {
  const size = drawingSize(image.width, image.height);
  const sx = size.width / analysis.width;
  const sy = size.height / analysis.height;
  const unit = Math.max(size.width, size.height) / 1000;
  const { layers: set, under } = strokeSet(analysis, sx, sy, params.randomness);
  const canvas = CANVASES[params.canvas] || CANVASES.cream;
  const medium = BRUSH_STYLES[params.brushStyle] || BRUSH_STYLES.oil;
  const total = set.reduce((n, l) => n + l.strokes.length, 0);

  const cursor = params.showBrush
    ? { kind: 'brush', color: '#c4185f', scale: unit * 0.95 }
    : null;

  const drawing = createDrawing({
    width: size.width,
    height: size.height,
    background: { color: canvas.color },
    cursor,
    meta: { mode: 'painter', strokes: total, status: `${total.toLocaleString('en-US')} brush strokes in ${set.length} layers` },
  });

  const overlayTex = medium.overlayOverride || canvas.overlay || 'weave';
  const overlayBoost = medium.mode === 'pastel' ? 0.85 : 0.6;
  drawing.overlay = params.canvasTexture > 0
    ? { texture: overlayTex, strength: (params.canvasTexture / 100) * overlayBoost, blend: 'overlay' }
    : null;

  const darkSurface = params.canvas === 'charcoal' || params.canvas === 'midnight';
  const baseComposite = medium.composite === 'multiply' && darkSurface ? 'source-over' : medium.composite;

  const styleFor = new Map();
  const style = (r, g, b, width, alpha = medium.alpha, composite = baseComposite, cap = medium.cap, join = medium.join) => {
    const color = hex(quant(r), quant(g), quant(b));
    const wRounded = Math.max(0.5, Math.round(width * 10) / 10);
    const aRounded = Math.round(alpha * 100) / 100;
    const key = `${color}|${wRounded}|${aRounded}|${composite}|${cap}|${join}`;
    let id = styleFor.get(key);
    if (id === undefined) {
      id = addStyle(drawing, {
        color,
        width: wRounded,
        alpha: aRounded < 1 ? aRounded : undefined,
        composite: composite !== 'source-over' ? composite : undefined,
        cap,
        join,
      });
      styleFor.set(key, id);
    }
    return id;
  };

  const jitter = params.colorJitter / 100;
  const widthVariation = (params.randomness / 100) * 0.35;
  const nonEmptyLayers = set.filter((l) => l.strokes.length > 0).length;
  const totalMs = clamp(9000 + total * 0.8, 12000, 36000);
  const paintMs = params.underdrawing && under.length > 0 ? totalMs * 0.86 : totalMs;
  const layerMs = paintMs / Math.max(1, nonEmptyLayers);
  let t = 0;

  // Optional Stage 0: loose charcoal/burnt-umber artist underdrawing laid down first
  if (params.underdrawing && under.length > 0) {
    const sketchMs = Math.min(3400, totalMs * 0.14);
    let uLen = 0;
    for (let i = 0; i < under.length; i++) uLen += under[i].len + 4;
    const uStyle = addStyle(drawing, {
      color: darkSurface ? '#e6dfd2' : '#5e4b3c',
      width: Math.max(0.9, 1.45 * unit),
      alpha: darkSurface ? 0.34 : 0.32,
      cap: 'round',
      join: 'round',
    });
    for (let i = 0; i < under.length; i++) {
      const dur = Math.max(1.5, (sketchMs * (under[i].len + 4)) / Math.max(1, uLen));
      addStrokeGeometry(drawing, under[i], uStyle, t, t + dur, true);
      t += dur;
    }
    t += 120;
  }

  for (let li = 0; li < set.length; li++) {
    const layer = set[li];
    if (layer.strokes.length === 0) continue;
    let layerLength = 0;
    for (const s of layer.strokes) layerLength += s.geometry.len + layer.radius;
    const layerAlpha = medium.mode === 'watercolor'
      ? lerp(0.36, 0.72, set.length > 1 ? li / (set.length - 1) : 1)
      : medium.alpha;

    for (const s of layer.strokes) {
      const lightness = s.lightJitter * jitter * 38;
      let r = clamp(s.color[0] + lightness + s.tint[0] * jitter * 16, 0, 255);
      let g = clamp(s.color[1] + lightness + s.tint[1] * jitter * 16, 0, 255);
      let b = clamp(s.color[2] + lightness + s.tint[2] * jitter * 16, 0, 255);
      if (params.paletteMood && params.paletteMood !== 'natural') {
        [r, g, b] = applyMood(r, g, b, params.paletteMood);
      }

      const widthScale = medium.mode === 'watercolor' ? 1.18 : medium.mode === 'knife' ? 1.1 : 1;
      const width = Math.max(0.5, layer.radius * 2 * widthScale * (1 + s.widthJitter * widthVariation));
      const duration = Math.max(0.25, (layerMs * (s.geometry.len + layer.radius)) / layerLength);

      if (medium.mode === 'impasto' && layer.radius >= 3.5) {
        // Thick 3D impasto ridge: cast shadow under + rich pigment body + sunlit specular ridge
        const off = Math.max(0.8, layer.radius * 0.15);
        addStrokeGeometry(drawing, offsetGeometry(s.geometry, off, off), style(r * 0.75, g * 0.75, b * 0.76, width * 1.03, 0.56, 'source-over'), t, t + duration, false);
        addStrokeGeometry(drawing, s.geometry, style(r, g, b, width, 1, 'source-over'), t, t + duration, true);
        addStrokeGeometry(drawing, offsetGeometry(s.geometry, -off * 0.65, -off * 0.65), style(r + 32, g + 30, b + 24, width * 0.4, 0.42, 'source-over'), t, t + duration, false);
      } else if (medium.mode === 'knife' && layer.radius >= 3) {
        // Bold palette-knife flat slabs with crisp chiseled edge shadow & bright paint lip
        const off = Math.max(0.9, layer.radius * 0.16);
        addStrokeGeometry(drawing, offsetGeometry(s.geometry, off, off * 0.8), style(r * 0.7, g * 0.7, b * 0.72, width * 1.04, 0.52, 'source-over', 'butt', 'miter'), t, t + duration, false);
        addStrokeGeometry(drawing, s.geometry, style(r, g, b, width, 1, 'source-over', 'butt', 'miter'), t, t + duration, true);
        addStrokeGeometry(drawing, offsetGeometry(s.geometry, -off * 0.75, -off * 0.75), style(r + 42, g + 40, b + 36, width * 0.24, 0.55, 'source-over', 'butt', 'miter'), t, t + duration, false);
      } else if (medium.mode === 'bristle' && layer.radius >= 3.5) {
        // Multi-filament hog-bristle flat brush: base body + 2 offset bristle hair tracks
        const spread = layer.radius * 0.46;
        addStrokeGeometry(drawing, s.geometry, style(r, g, b, width * 0.88, 0.82, 'source-over'), t, t + duration, true);
        addStrokeGeometry(drawing, normalOffsetGeometry(s.geometry, spread), style(r + 18, g + 16, b + 14, width * 0.34, 0.72, 'source-over'), t, t + duration, false);
        addStrokeGeometry(drawing, normalOffsetGeometry(s.geometry, -spread), style(r * 0.86, g * 0.86, b * 0.88, width * 0.36, 0.72, 'source-over'), t, t + duration, false);
      } else if (medium.mode === 'pastel') {
        // Zero-freeze Soft Pastel: velvety powdery outer feather + rich chalk core + soft dust highlight
        if (layer.radius >= 3.5) {
          addStrokeGeometry(drawing, s.geometry, style(r, g, b, width * 1.24, 0.22, 'source-over'), t, t + duration, false);
          addStrokeGeometry(drawing, s.geometry, style(r, g, b, width * 0.92, 0.82, 'source-over'), t, t + duration, true);
          addStrokeGeometry(drawing, normalOffsetGeometry(s.geometry, -layer.radius * 0.22), style(r + 22, g + 22, b + 20, width * 0.42, 0.26, 'source-over'), t, t + duration, false);
        } else {
          addStrokeGeometry(drawing, s.geometry, style(r, g, b, width, 0.84, 'source-over'), t, t + duration, true);
        }
      } else if (medium.mode === 'watercolor' && layer.radius >= 5) {
        // Wet translucent glaze + subtle pigment-bloom core
        addStrokeGeometry(drawing, s.geometry, style(r, g, b, width * 1.12, layerAlpha * 0.55, baseComposite), t, t + duration, false);
        addStrokeGeometry(drawing, s.geometry, style(r, g, b, width * 0.86, layerAlpha, baseComposite), t, t + duration, true);
      } else {
        addStrokeGeometry(drawing, s.geometry, style(r, g, b, width, layerAlpha, baseComposite), t, t + duration, true);
      }
      t += duration;
    }
  }

  // On Watercolor + Underdrawing ("Ink & Wash"), finish with delicate archival ink accents
  if (params.underdrawing && medium.mode === 'watercolor' && under.length > 0) {
    const inkMs = 1800;
    let uLen = 0;
    for (let i = 0; i < under.length; i++) uLen += under[i].len + 4;
    const inkStyle = addStyle(drawing, {
      color: darkSurface ? '#f2ead8' : '#2d241c',
      width: Math.max(0.75, 1.15 * unit),
      alpha: 0.52,
      cap: 'round',
      join: 'round',
    });
    for (let i = 0; i < under.length; i++) {
      const dur = Math.max(1, (inkMs * (under[i].len + 4)) / Math.max(1, uLen));
      addStrokeGeometry(drawing, under[i], inkStyle, t, t + dur, true);
      t += dur;
    }
  }

  finalizeDrawing(drawing);
  drawing.duration = Math.max(drawing.duration, 1000);
  if (drawing.cursor && drawing.cursor.kind === 'brush') {
    drawing.cursor.hideAfter = drawing.duration;
  }
  return drawing;
}

// ---------------------------------------------------------------- definition

export const painterMode = {
  id: 'painter',
  label: 'Painter',
  short: 'Painter',
  icon: 'brush',
  tagline: 'Repaints like a fine-art studio artist in Oil, Bristle Brush, Heavy Impasto, Palette Knife, Watercolor, Gouache, or Soft Pastel.',
  busyTitle: 'Planning the brush strokes',
  available: true,
  controls: [
    { group: 'Brushes & Medium' },
    {
      id: 'brushStyle', label: 'Medium', type: 'select', default: 'oil',
      options: Object.entries(BRUSH_STYLES).map(([value, b]) => ({ value, label: b.label })),
      hint: 'Switch instantly between oil, multi-filament bristle brush, heavy impasto, palette knife, watercolour, gouache, and soft pastel.',
    },
    {
      id: 'brushMax', label: 'Largest brush', type: 'range', min: 12, max: 80, step: 1, default: 40, heavy: true,
      format: (v) => `${v} px`,
      hint: 'Diameter of the broad strokes that lay down the colour.',
    },
    {
      id: 'brushMin', label: 'Smallest brush', type: 'range', min: 3, max: 20, step: 1, default: 6, heavy: true,
      format: (v) => `${v} px`,
      hint: 'Diameter of the finest detail strokes.',
    },
    { id: 'layers', label: 'Layers', type: 'range', min: 2, max: 6, step: 1, default: 4, heavy: true },
    {
      id: 'strokeLength', label: 'Stroke length', type: 'range', min: 4, max: 40, step: 1, default: 14, heavy: true,
      hint: 'Longer strokes sweep further along the contours.',
    },
    {
      id: 'detail', label: 'Detail', type: 'range', min: 0, max: 100, step: 1, default: 50, heavy: true,
      hint: 'How closely the finer layers chase the photo. High means more strokes.',
    },
    { group: 'Studio & Paint' },
    {
      id: 'paletteMood', label: 'Color harmony', type: 'select', default: 'natural',
      options: Object.entries(PALETTE_MOODS).map(([value, m]) => ({ value, label: m.label })),
      hint: 'Instant studio glazing mood — Rembrandt gold, Nordic twilight, Impressionist vivid, or Old Master.',
    },
    {
      id: 'underdrawing', label: 'Charcoal underdrawing', type: 'toggle', default: false,
      hint: 'Sketch loose artist guide lines first before painting over them (adds crisp ink lines on Watercolor).',
    },
    {
      id: 'showBrush', label: 'Show paintbrush', type: 'toggle', default: true,
      hint: 'Watch a live artist paintbrush dipped in each stroke’s paint colour.',
    },
    { id: 'colorJitter', label: 'Color jitter', type: 'range', min: 0, max: 100, step: 1, default: 20, format: (v) => `${v}%` },
    {
      id: 'randomness', label: 'Randomness', type: 'range', min: 0, max: 100, step: 1, default: 25, format: (v) => `${v}%`,
      hint: 'Wobble in the strokes and variation in their width.',
    },
    { id: 'canvasTexture', label: 'Canvas texture', type: 'range', min: 0, max: 100, step: 1, default: 35, format: (v) => `${v}%` },
    {
      id: 'canvas', label: 'Canvas', type: 'select', default: 'cream',
      options: Object.entries(CANVASES).map(([value, c]) => ({ value, label: c.label })),
    },
  ],
  presets: [
    {
      id: 'impressionist', label: 'Impressionist',
      values: { brushStyle: 'oil', paletteMood: 'vivid', underdrawing: false, showBrush: true, brushMax: 40, brushMin: 6, layers: 4, strokeLength: 14, detail: 50, colorJitter: 20, randomness: 25, canvasTexture: 35, canvas: 'cream' },
    },
    {
      id: 'bristle-studio', label: 'Bristle oil',
      values: { brushStyle: 'bristle', paletteMood: 'warm', underdrawing: true, showBrush: true, brushMax: 46, brushMin: 7, layers: 4, strokeLength: 16, detail: 55, colorJitter: 22, randomness: 26, canvasTexture: 48, canvas: 'linen' },
    },
    {
      id: 'impasto', label: 'Heavy impasto',
      values: { brushStyle: 'impasto', paletteMood: 'warm', underdrawing: false, showBrush: true, brushMax: 52, brushMin: 9, layers: 4, strokeLength: 12, detail: 45, colorJitter: 32, randomness: 38, canvasTexture: 50, canvas: 'linen' },
    },
    {
      id: 'palette-knife', label: 'Palette knife',
      values: { brushStyle: 'knife', paletteMood: 'vivid', underdrawing: true, showBrush: true, brushMax: 58, brushMin: 11, layers: 4, strokeLength: 10, detail: 42, colorJitter: 36, randomness: 32, canvasTexture: 55, canvas: 'cream' },
    },
    {
      id: 'watercolor', label: 'Ink & watercolor',
      values: { brushStyle: 'watercolor', paletteMood: 'natural', underdrawing: true, showBrush: true, brushMax: 48, brushMin: 7, layers: 4, strokeLength: 18, detail: 55, colorJitter: 14, randomness: 22, canvasTexture: 55, canvas: 'watercolor' },
    },
    {
      id: 'pastel', label: 'Soft pastel',
      values: { brushStyle: 'pastel', paletteMood: 'natural', underdrawing: false, showBrush: true, brushMax: 34, brushMin: 6, layers: 4, strokeLength: 12, detail: 55, colorJitter: 24, randomness: 30, canvasTexture: 60, canvas: 'charcoal' },
    },
    {
      id: 'fine', label: 'Fine gouache',
      values: { brushStyle: 'gouache', paletteMood: 'muted', underdrawing: false, showBrush: true, brushMax: 28, brushMin: 4, layers: 5, strokeLength: 20, detail: 65, colorJitter: 8, randomness: 10, canvasTexture: 20, canvas: 'white' },
    },
    {
      id: 'dabs', label: 'Pointillist',
      values: { brushStyle: 'oil', paletteMood: 'vivid', underdrawing: false, showBrush: false, brushMax: 18, brushMin: 5, layers: 3, strokeLength: 4, detail: 40, colorJitter: 55, randomness: 30, canvasTexture: 40, canvas: 'cream' },
    },
  ],
  analyze,
  build,
};
