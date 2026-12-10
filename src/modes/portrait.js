/**
 * Artist Portrait mode: draws portraits like a real fine-art sketch artist — light
 * construction lines -> crisp facial contours & hair flow -> 3-tier directional
 * cross-hatching -> deep shadow accents -> optional white chalk highlights, animated
 * live with an artist's hand holding a fountain pen.
 */
import { stage } from '../core/job.js';
import { toGrayscale, resizeGray } from '../core/grayscale.js';
import { PORTRAIT_GROUPS, unpackPortrait } from '../core/portraitCodec.js';
import { createNoise2D } from '../core/noise.js';
import { drawingSize } from '../core/loadImage.js';
import { createDrawing, addStyle, addStrokeGeometry, strokeGeometry, finalizeDrawing } from '../engine/drawOps.js';
import { registerCursorType } from '../engine/renderer.js';
import { drawFountainCursor, HAND_STYLES } from '../engine/sprites.js';
import { runWorker, WorkerUnavailableError } from '../workers/client.js';

registerCursorType('fountain-hand', drawFountainCursor);

const ANALYSIS_LONG_SIDE = 820;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

const createWorker = () => new Worker(new URL('../workers/portrait.worker.js', import.meta.url), { type: 'module' });

export const PORTRAIT_PAPERS = {
  sketchbook: {
    label: 'Sketchbook white',
    background: { color: '#f9f8f4', texture: 'paper', vignette: 0.14, vignetteColor: '60,55,45' },
  },
  cream: {
    label: 'Warm cream pad',
    background: { color: '#f3ece0', texture: 'paper', vignette: 0.18, vignetteColor: '80,65,45' },
  },
  kraft: {
    label: 'Toned kraft',
    background: { color: '#d7c3a3', texture: 'kraft', vignette: 0.22, vignetteColor: '55,35,15' },
  },
  parchment: {
    label: 'Vintage parchment',
    background: { color: '#efe2c7', texture: 'paper', vignette: 0.24, vignetteColor: '85,52,20' },
  },
  pure: {
    label: 'Bright Bristol',
    background: { color: '#ffffff' },
  },
};

export const PORTRAIT_MEDIUMS = {
  fountain: {
    label: 'Fountain pen',
    bodyColor: '#f7f8fa',
    lightAlpha: 0.24,
    contourAlpha: 0.86,
    hatchAlpha: [0.46, 0.56, 0.72],
    accentAlpha: 0.96,
    contourScale: 1.0,
    hatchScale: 0.62,
    accentScale: 1.38,
    chalkHighlights: false,
    grain: null,
  },
  graphite: {
    label: 'Graphite pencil',
    bodyColor: '#e2c055',
    lightAlpha: 0.22,
    contourAlpha: 0.74,
    hatchAlpha: [0.38, 0.48, 0.66],
    accentAlpha: 0.88,
    contourScale: 1.15,
    hatchScale: 0.82,
    accentScale: 1.55,
    chalkHighlights: false,
    grain: 0.72,
  },
  ballpoint: {
    label: 'Blue ballpoint',
    bodyColor: '#e8edf7',
    lightAlpha: 0.2,
    contourAlpha: 0.78,
    hatchAlpha: [0.36, 0.46, 0.64],
    accentAlpha: 0.92,
    contourScale: 0.88,
    hatchScale: 0.56,
    accentScale: 1.22,
    chalkHighlights: false,
    grain: null,
  },
  sepia: {
    label: 'Sanguine / Sepia',
    bodyColor: '#7a3b2a',
    lightAlpha: 0.26,
    contourAlpha: 0.82,
    hatchAlpha: [0.42, 0.52, 0.7],
    accentAlpha: 0.94,
    contourScale: 1.08,
    hatchScale: 0.72,
    accentScale: 1.48,
    chalkHighlights: false,
    grain: 0.76,
  },
  charcoal: {
    label: 'Charcoal & white chalk',
    bodyColor: '#2d3038',
    lightAlpha: 0.28,
    contourAlpha: 0.86,
    hatchAlpha: [0.44, 0.56, 0.76],
    accentAlpha: 0.95,
    contourScale: 1.35,
    hatchScale: 0.95,
    accentScale: 1.75,
    chalkHighlights: true,
    grain: 0.68,
  },
};

// ------------------------------------------------------------------ analysis

async function analyze(image, params, ctx) {
  const long = Math.max(image.width, image.height);
  const k = Math.min(1, ANALYSIS_LONG_SIDE / long);
  const aw = Math.max(48, Math.round(image.width * k));
  const ah = Math.max(48, Math.round(image.height * k));

  const options = {
    detail: params.detail,
    shading: params.shading,
    contrast: params.contrast,
    hatchStyle: params.hatchStyle,
    seed: 7,
  };

  await stage(ctx, 0.02, 'Handing over to a background worker');
  const progress = (fraction, label) => ctx.onProgress && ctx.onProgress(0.02 + 0.98 * fraction, label);

  try {
    const rgbaCopy = new Uint8ClampedArray(image.getImageData().data);
    const done = await runWorker(
      createWorker,
      { rgba: rgbaCopy, srcWidth: image.width, srcHeight: image.height, width: aw, height: ah, options },
      { transfer: [rgbaCopy.buffer], signal: ctx.signal, onProgress: progress }
    );
    return { width: done.width, height: done.height, ...unpackPortrait(done.packed), cache: new Map() };
  } catch (err) {
    if (!(err instanceof WorkerUnavailableError)) throw err;
    await stage(ctx, 0.04, 'Sketching portrait (no background workers)');
    const { analyzePortrait } = await import('../core/hatch.js');
    const fullGray = toGrayscale(image.getImageData().data, image.width, image.height);
    const gray = image.width === aw && image.height === ah
      ? fullGray
      : resizeGray(fullGray, image.width, image.height, aw, ah);
    const result = await analyzePortrait(gray, aw, ah, options, { signal: ctx.signal, onProgress: progress });
    return { ...result, cache: new Map() };
  }
}

// --------------------------------------------------------------------- build

/** Scale & add delicate organic pen wobble to every stroke group (memoised). */
function scaledGroups(analysis, sx, sy, unit, wobbleAmt) {
  if (!analysis.cache) analysis.cache = new Map();
  const key = `${sx.toFixed(4)}|${sy.toFixed(4)}|${wobbleAmt.toFixed(2)}`;
  let cached = analysis.cache.get(key);
  if (cached) return cached;

  const noise = createNoise2D(41);
  const amp = wobbleAmt * unit * 0.45;
  const f = 0.018 / Math.max(0.5, unit);

  const transformGroup = (list, phase) =>
    list.map((src, idx) => {
      const n = src.length >> 1;
      const pts = new Float32Array(src.length);
      for (let i = 0; i < n; i++) {
        const x = src[2 * i] * sx;
        const y = src[2 * i + 1] * sy;
        if (amp > 0.01) {
          const w1 = noise(x * f + phase, y * f + idx * 0.13);
          const w2 = noise(x * f + 37.3 + phase, y * f + 11.7 + idx * 0.13);
          pts[2 * i] = x + w1 * amp;
          pts[2 * i + 1] = y + w2 * amp;
        } else {
          pts[2 * i] = x;
          pts[2 * i + 1] = y;
        }
      }
      return strokeGeometry(pts);
    });

  cached = {};
  for (let g = 0; g < PORTRAIT_GROUPS.length; g++) {
    const name = PORTRAIT_GROUPS[g];
    cached[name] = transformGroup(analysis[name] || [], g * 19.3);
  }
  analysis.cache.clear();
  analysis.cache.set(key, cached);
  return cached;
}

function build(analysis, params, { image }) {
  const size = drawingSize(image.width, image.height);
  const sx = size.width / analysis.width;
  const sy = size.height / analysis.height;
  const unit = Math.max(size.width, size.height) / 1000;

  const paper = PORTRAIT_PAPERS[params.paper] || PORTRAIT_PAPERS.sketchbook;
  const med = PORTRAIT_MEDIUMS[params.medium] || PORTRAIT_MEDIUMS.fountain;
  const groups = scaledGroups(analysis, sx, sy, unit, params.wobble);

  const useHighlights = med.chalkHighlights && (params.paper === 'kraft' || params.paper === 'parchment' || params.paper === 'cream');
  const stageList = [
    { key: 'lightContours', list: groups.lightContours },
    { key: 'contours', list: groups.contours },
    { key: 'hatch1', list: groups.hatch1 },
    { key: 'hatch2', list: groups.hatch2 },
    { key: 'hatch3', list: groups.hatch3 },
    { key: 'darkAccents', list: groups.darkAccents },
  ];
  if (useHighlights) stageList.push({ key: 'highlights', list: groups.highlights });

  let totalStrokes = 0;
  let totalLen = 0;
  for (const st of stageList) {
    totalStrokes += st.list.length;
    for (let i = 0; i < st.list.length; i++) totalLen += st.list[i].len;
  }

  // Cursor choice: full Artist Hand + Fountain Pen, floating Fountain Pen, minimal dot, or hidden
  let cursor = null;
  if (params.cursorStyle === 'fountain-hand') {
    cursor = {
      kind: 'fountain-hand',
      style: params.handStyle || 'skin',
      color: params.inkColor,
      bodyColor: med.bodyColor,
      scale: unit * 0.92,
      penOnly: false,
    };
  } else if (params.cursorStyle === 'pen-only') {
    cursor = {
      kind: 'fountain-hand',
      style: params.handStyle || 'skin',
      color: params.inkColor,
      bodyColor: med.bodyColor,
      scale: unit * 0.88,
      penOnly: true,
    };
  } else if (params.cursorStyle === 'dot') {
    cursor = { kind: 'dot', color: params.inkColor, radius: 3.2 * unit };
  }

  const hatchCount = groups.hatch1.length + groups.hatch2.length + groups.hatch3.length;
  const contourCount = groups.lightContours.length + groups.contours.length;
  const drawing = createDrawing({
    width: size.width,
    height: size.height,
    background: { ...paper.background },
    cursor,
    meta: {
      mode: 'portrait',
      strokes: totalStrokes,
      status: `${contourCount.toLocaleString('en-US')} contour lines · ${hatchCount.toLocaleString('en-US')} shading hatches`,
      emptyMessage: 'This image is almost completely blank. Try lowering contrast or choosing another photo.',
    },
  });

  if (totalStrokes === 0) {
    finalizeDrawing(drawing);
    drawing.duration = 1000;
    return drawing;
  }

  const baseW = Math.max(0.35, params.lineWidth * unit);
  const grainOpts = med.grain ? { texture: 'grain', grain: med.grain, grainCell: 2 } : {};

  const styles = {
    lightContours: addStyle(drawing, {
      color: params.inkColor,
      width: Math.max(0.35, baseW * med.contourScale * 0.65),
      alpha: med.lightAlpha,
      cap: 'round',
      join: 'round',
    }),
    contours: addStyle(drawing, {
      color: params.inkColor,
      width: Math.max(0.45, baseW * med.contourScale),
      alpha: med.contourAlpha,
      cap: 'round',
      join: 'round',
      ...grainOpts,
    }),
    hatch1: addStyle(drawing, {
      color: params.inkColor,
      width: Math.max(0.3, baseW * med.hatchScale * 0.92),
      alpha: med.hatchAlpha[0],
      cap: 'round',
      join: 'round',
    }),
    hatch2: addStyle(drawing, {
      color: params.inkColor,
      width: Math.max(0.3, baseW * med.hatchScale),
      alpha: med.hatchAlpha[1],
      cap: 'round',
      join: 'round',
    }),
    hatch3: addStyle(drawing, {
      color: params.inkColor,
      width: Math.max(0.35, baseW * med.hatchScale * 1.12),
      alpha: med.hatchAlpha[2],
      cap: 'round',
      join: 'round',
    }),
    darkAccents: addStyle(drawing, {
      color: params.inkColor,
      width: Math.max(0.6, baseW * med.accentScale),
      alpha: med.accentAlpha,
      cap: 'round',
      join: 'round',
      ...grainOpts,
    }),
    highlights: addStyle(drawing, {
      color: '#fbf9f2',
      width: Math.max(0.8, baseW * 1.45),
      alpha: 0.72,
      cap: 'round',
      join: 'round',
    }),
  };

  // Pace drawing naturally: ~16–36 seconds total so contour work is deliberate and hatching flows swiftly
  const targetMs = clamp(12000 + (totalLen / unit) * 0.16, 15000, 36000);
  const baseSpeed = totalLen > 0 ? totalLen / (targetMs * 0.88) : 1;

  // Hatch flicks are drawn briskly like a real artist's wrist; contours are slightly more deliberate
  const speedMul = {
    lightContours: 1.2,
    contours: 0.82,
    hatch1: 1.35,
    hatch2: 1.45,
    hatch3: 1.5,
    darkAccents: 0.78,
    highlights: 1.15,
  };

  let t = 0;
  let prev = null;
  for (const { key, list } of stageList) {
    if (list.length === 0) continue;
    const styleId = styles[key];
    const sp = baseSpeed * (speedMul[key] || 1);
    const maxGap = key.startsWith('hatch') ? 22 : 90;
    for (let i = 0; i < list.length; i++) {
      const geom = list[i];
      const pts = geom.pts;
      if (prev) {
        const gapDist = Math.hypot(pts[0] - prev[0], pts[1] - prev[1]);
        t += clamp(gapDist / (sp * 9), 0, maxGap);
      }
      const dur = Math.max(1.5, geom.len / sp);
      addStrokeGeometry(drawing, geom, styleId, t, t + dur, true);
      t += dur;
      prev = [pts[pts.length - 2], pts[pts.length - 1]];
    }
    // Brief breath between artist phases (contours -> hatching -> cross-hatching -> accents)
    t += 120;
  }

  finalizeDrawing(drawing);
  drawing.duration = Math.max(drawing.duration, 1000);
  if (drawing.cursor && drawing.cursor.kind === 'fountain-hand') {
    drawing.cursor.hideAfter = drawing.duration;
  }
  return drawing;
}

// ---------------------------------------------------------------- definition

export const portraitMode = {
  id: 'portrait',
  label: 'Artist Portrait',
  short: 'Portrait',
  icon: 'portrait',
  tagline: 'Draws portraits like a real sketch artist: contours & hair flow first, then multi-layer cross-hatching and deep shadows.',
  busyTitle: 'Studying contours and shading',
  available: true,
  controls: [
    { group: 'Artist Technique' },
    {
      id: 'medium', label: 'Medium', type: 'select', default: 'fountain',
      options: Object.entries(PORTRAIT_MEDIUMS).map(([value, m]) => ({ value, label: m.label })),
      hint: 'Switch instantly between fountain pen, graphite, ballpoint, sanguine sepia, or charcoal + white chalk.',
    },
    {
      id: 'hatchStyle', label: 'Shading style', type: 'select', default: 'crosshatch', heavy: true,
      options: [
        { value: 'crosshatch', label: 'Classic cross-hatch' },
        { value: 'contour', label: 'Contour form-flow' },
        { value: 'parallel', label: 'Parallel engraving' },
      ],
      hint: 'Cross-hatch weaves diagonal ink tones; Contour bends shading around cheeks, nose, and hair.',
    },
    {
      id: 'shading', label: 'Shading density', type: 'range', min: 0, max: 100, step: 1, default: 70, heavy: true,
      format: (v) => `${v}%`,
      hint: 'How lush the hatching layers are. Set to 0% for pure structural contours.',
    },
    {
      id: 'detail', label: 'Line detail', type: 'range', min: 15, max: 100, step: 1, default: 62, heavy: true,
      format: (v) => `${v}%`,
      hint: 'Controls eyes, lashes, lips, and fine hair contour detail.',
    },
    {
      id: 'contrast', label: 'Tonal contrast', type: 'range', min: 10, max: 100, step: 1, default: 58, heavy: true,
      format: (v) => `${v}%`,
      hint: 'Higher contrast keeps cheekbone & nose highlights crisp white while deepening shadows.',
    },
    { group: 'Pen & Paper' },
    { id: 'inkColor', label: 'Ink color', type: 'color', default: '#1a1d24' },
    {
      id: 'lineWidth', label: 'Nib width', type: 'range', min: 0.5, max: 3.5, step: 0.1, default: 1.3,
      format: (v) => `${v.toFixed(1)} px`,
    },
    {
      id: 'wobble', label: 'Hand feel', type: 'range', min: 0, max: 4, step: 0.2, default: 0.8,
      format: (v) => v.toFixed(1),
      hint: 'Subtle organic wrist movement on every ink stroke.',
    },
    {
      id: 'paper', label: 'Paper', type: 'select', default: 'sketchbook',
      options: Object.entries(PORTRAIT_PAPERS).map(([value, p]) => ({ value, label: p.label })),
    },
    { group: 'Artist Hand' },
    {
      id: 'cursorStyle', label: 'Drawing tool', type: 'select', default: 'fountain-hand',
      options: [
        { value: 'fountain-hand', label: 'Artist hand + fountain pen' },
        { value: 'pen-only', label: 'Fountain pen only' },
        { value: 'dot', label: 'Minimal nib dot' },
        { value: 'none', label: 'Hidden' },
      ],
    },
    {
      id: 'handStyle', label: 'Hand style', type: 'select', default: 'skin',
      options: Object.entries(HAND_STYLES).map(([value, h]) => ({ value, label: h.label })),
    },
  ],
  presets: [
    {
      id: 'fountain-portrait', label: 'Fountain portrait',
      values: { medium: 'fountain', hatchStyle: 'crosshatch', shading: 72, detail: 64, contrast: 60, inkColor: '#1a1d24', lineWidth: 1.3, wobble: 0.8, paper: 'sketchbook', cursorStyle: 'fountain-hand' },
    },
    {
      id: 'contour-ink', label: 'Contour flow',
      values: { medium: 'fountain', hatchStyle: 'contour', shading: 74, detail: 66, contrast: 58, inkColor: '#191d28', lineWidth: 1.3, wobble: 0.6, paper: 'sketchbook', cursorStyle: 'fountain-hand' },
    },
    {
      id: 'graphite-study', label: 'Graphite study',
      values: { medium: 'graphite', hatchStyle: 'crosshatch', shading: 68, detail: 56, contrast: 50, inkColor: '#2c2e34', lineWidth: 1.5, wobble: 1.2, paper: 'cream', cursorStyle: 'fountain-hand' },
    },
    {
      id: 'ballpoint-blue', label: 'Blue ballpoint',
      values: { medium: 'ballpoint', hatchStyle: 'crosshatch', shading: 76, detail: 64, contrast: 62, inkColor: '#193b8c', lineWidth: 1.1, wobble: 0.7, paper: 'sketchbook', cursorStyle: 'pen-only' },
    },
    {
      id: 'davinci-sepia', label: 'Renaissance sepia',
      values: { medium: 'sepia', hatchStyle: 'contour', shading: 70, detail: 58, contrast: 56, inkColor: '#6b2a19', lineWidth: 1.4, wobble: 1.0, paper: 'parchment', cursorStyle: 'fountain-hand' },
    },
    {
      id: 'charcoal-chalk', label: 'Charcoal & chalk',
      values: { medium: 'charcoal', hatchStyle: 'crosshatch', shading: 72, detail: 54, contrast: 66, inkColor: '#1f1d1b', lineWidth: 1.7, wobble: 1.4, paper: 'kraft', cursorStyle: 'fountain-hand' },
    },
    {
      id: 'engraving', label: 'Copper engraving',
      values: { medium: 'fountain', hatchStyle: 'parallel', shading: 80, detail: 70, contrast: 66, inkColor: '#151822', lineWidth: 1.1, wobble: 0.3, paper: 'pure', cursorStyle: 'pen-only' },
    },
  ],
  analyze,
  build,
};
