/**
 * Procedural textures. Nothing is loaded from disk: every tile is generated once from
 * a seeded PRNG, cached, and turned into a scale-invariant canvas pattern on demand.
 *
 * Fixes & upgrades:
 *   - Scale-invariant `paintBackground()` (textures match identically across 1x/2x/3x PNG/Video)
 *   - LRU-bounded `grainCache` (prevents unbounded GPU canvas leaks while dragging colour pickers)
 *   - Integer grain tile sizes (`cells * cell`, eliminating OOB pixel writes & uneven scaling)
 *   - WeakMap pattern cache in `paintOverlay()` (eliminates per-frame CanvasPattern allocation)
 *   - New surfaces: `kraft`, `linen`, `watercolor`
 */
import { mulberry32 } from '../core/noise.js';

const tileCache = new Map();
const grainCache = new Map();
const MAX_GRAIN_TILES = 64;
const overlayPatternCache = new WeakMap(); // ctx -> { key, pattern }

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

/** Parse "#rrggbb" into [r, g, b]. */
export function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || '');
  return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : [0, 0, 0];
}

function applyPatternScale(pattern, scale) {
  if (pattern && scale !== 1 && typeof pattern.setTransform === 'function' && typeof DOMMatrix !== 'undefined') {
    pattern.setTransform(new DOMMatrix().scale(scale, scale));
  }
}

/** Fine speckle: dark and light flecks with very low alpha, like paper tooth. */
function speckle(ctx, size, rand, { darkRgb, lightRgb, darkMax, lightMax }) {
  const img = ctx.createImageData(size, size);
  const d = img.data;
  for (let i = 0; i < size * size; i++) {
    const r = rand();
    const o = i * 4;
    if (r < 0.5) {
      d[o] = darkRgb[0]; d[o + 1] = darkRgb[1]; d[o + 2] = darkRgb[2];
      d[o + 3] = (0.5 - r) * 2 * darkMax;
    } else {
      d[o] = lightRgb[0]; d[o + 1] = lightRgb[1]; d[o + 2] = lightRgb[2];
      d[o + 3] = (r - 0.5) * 2 * lightMax;
    }
  }
  ctx.putImageData(img, 0, 0);
}

/** Soft translucent blobs, drawn with wrap-around so the tile repeats without seams. */
function smudges(ctx, size, rand, count, rgb, alpha, minR, maxR) {
  for (let i = 0; i < count; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const r = minR + rand() * (maxR - minR);
    for (let ox = -size; ox <= size; ox += size) {
      for (let oy = -size; oy <= size; oy += size) {
        const g = ctx.createRadialGradient(x + ox, y + oy, 0, x + ox, y + oy, r);
        g.addColorStop(0, `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${alpha})`);
        g.addColorStop(1, `rgba(${rgb[0]},${rgb[1]},${rgb[2]},0)`);
        ctx.fillStyle = g;
        ctx.fillRect(x + ox - r, y + oy - r, r * 2, r * 2);
      }
    }
  }
}

function buildTile(kind) {
  const rand = mulberry32(kind.length * 7919 + 13);
  if (kind === 'paper' || kind === 'kraft') {
    const size = 256;
    const c = makeCanvas(size, size);
    const ctx = c.getContext('2d');
    const isKraft = kind === 'kraft';
    speckle(ctx, size, rand, {
      darkRgb: isKraft ? [85, 58, 34] : [90, 78, 55],
      lightRgb: isKraft ? [245, 232, 208] : [255, 255, 255],
      darkMax: isKraft ? 32 : 24,
      lightMax: isKraft ? 24 : 30,
    });
    ctx.lineWidth = 1;
    const fibers = isKraft ? 110 : 70;
    for (let i = 0; i < fibers; i++) {
      const x = rand() * size;
      const y = rand() * size;
      const a = rand() * Math.PI * 2;
      const l = 4 + rand() * 14;
      ctx.strokeStyle = isKraft
        ? `rgba(92,62,36,${0.05 + rand() * 0.06})`
        : `rgba(110,95,70,${0.03 + rand() * 0.04})`;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l);
      ctx.stroke();
    }
    return c;
  }
  if (kind === 'chalkboard') {
    const size = 512;
    const c = makeCanvas(size, size);
    const ctx = c.getContext('2d');
    smudges(ctx, size, rand, 16, [255, 255, 255], 0.045, 60, 170);
    const dust = makeCanvas(size, size);
    speckle(dust.getContext('2d'), size, rand, {
      darkRgb: [0, 0, 0], lightRgb: [255, 255, 255], darkMax: 40, lightMax: 34,
    });
    ctx.drawImage(dust, 0, 0);
    dust.width = 0;
    dust.height = 0;
    return c;
  }
  if (kind === 'blueprint') {
    const size = 192;
    const c = makeCanvas(size, size);
    const ctx = c.getContext('2d');
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(255,255,255,0.07)';
    ctx.beginPath();
    for (let p = 0.5; p < size; p += 24) {
      ctx.moveTo(p, 0); ctx.lineTo(p, size);
      ctx.moveTo(0, p); ctx.lineTo(size, p);
    }
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255,255,255,0.16)';
    ctx.beginPath();
    ctx.moveTo(0.5, 0); ctx.lineTo(0.5, size);
    ctx.moveTo(0, 0.5); ctx.lineTo(size, 0.5);
    ctx.stroke();
    return c;
  }
  if (kind === 'weave' || kind === 'linen') {
    // Canvas weave / fine Belgian linen: grey values around 128 for overlay/soft-light compositing.
    const period = kind === 'linen' ? 4 : 6;
    const size = kind === 'linen' ? 96 : 96;
    const c = makeCanvas(size, size);
    const ctx = c.getContext('2d');
    const img = ctx.createImageData(size, size);
    const amp = kind === 'linen' ? 120 : 150;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const warp = Math.sin(((x % period) / period) * Math.PI);
        const weft = Math.sin(((y % period) / period) * Math.PI);
        const over = ((Math.floor(x / period) + Math.floor(y / period)) & 1) === 0;
        const h = over ? warp * 0.8 + weft * 0.2 : weft * 0.8 + warp * 0.2;
        const v = 128 + (h - 0.6) * amp + (rand() - 0.5) * 16;
        const o = (y * size + x) * 4;
        img.data[o] = img.data[o + 1] = img.data[o + 2] = Math.max(0, Math.min(255, v));
        img.data[o + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    return c;
  }
  if (kind === 'watercolor' || kind === 'pastel-paper') {
    // Cold-press watercolour / toothy pastel paper grain centred at 128 for overlay compositing.
    const isPastel = kind === 'pastel-paper';
    const size = 160;
    const c = makeCanvas(size, size);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#808080';
    ctx.fillRect(0, 0, size, size);
    smudges(ctx, size, rand, isPastel ? 28 : 36, [255, 255, 255], isPastel ? 0.14 : 0.12, 8, 24);
    smudges(ctx, size, rand, isPastel ? 28 : 36, [0, 0, 0], isPastel ? 0.14 : 0.1, 8, 22);
    const tooth = makeCanvas(size, size);
    speckle(tooth.getContext('2d'), size, rand, {
      darkRgb: [0, 0, 0],
      lightRgb: [255, 255, 255],
      darkMax: isPastel ? 68 : 32,
      lightMax: isPastel ? 64 : 32,
    });
    ctx.drawImage(tooth, 0, 0);
    tooth.width = 0;
    tooth.height = 0;
    return c;
  }
  if (kind === 'whiteboard-smudged') {
    const size = 512;
    const c = makeCanvas(size, size);
    const ctx = c.getContext('2d');
    ctx.lineCap = 'round';
    for (let i = 0; i < 22; i++) {
      const y = rand() * size;
      const x = rand() * size;
      const len = 120 + rand() * 260;
      const tilt = (rand() - 0.5) * 0.35;
      ctx.lineWidth = 18 + rand() * 40;
      ctx.strokeStyle = `rgba(110,125,150,${0.025 + rand() * 0.03})`;
      for (const ox of [-size, 0, size]) {
        ctx.beginPath();
        ctx.moveTo(x + ox, y);
        ctx.lineTo(x + ox + Math.cos(tilt) * len, y + Math.sin(tilt) * len);
        ctx.stroke();
      }
    }
    ctx.lineWidth = 1;
    for (let i = 0; i < 40; i++) {
      const x = rand() * size;
      const y = rand() * size;
      const a = rand() * Math.PI;
      const l = 6 + rand() * 26;
      ctx.strokeStyle = `rgba(90,100,125,${0.05 + rand() * 0.06})`;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l);
      ctx.stroke();
    }
    return c;
  }
  if (kind === 'whiteboard-grid') {
    const size = 160;
    const c = makeCanvas(size, size);
    const ctx = c.getContext('2d');
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(90,140,200,0.16)';
    ctx.beginPath();
    for (let p = 0.5; p < size; p += 32) {
      ctx.moveTo(p, 0); ctx.lineTo(p, size);
      ctx.moveTo(0, p); ctx.lineTo(size, p);
    }
    ctx.stroke();
    return c;
  }
  return null;
}

function getTile(kind) {
  if (!tileCache.has(kind)) tileCache.set(kind, buildTile(kind));
  return tileCache.get(kind);
}

/**
 * Paint the drawing background (colour + scale-invariant texture + vignette).
 * When `transparent` is true, clears the canvas to transparent alpha instead.
 * @param {{color: string, texture?: string, vignette?: number, vignetteColor?: string}} bg
 */
export function paintBackground(ctx, w, h, bg, scale = 1, transparent = false) {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  if (transparent) {
    if (typeof ctx.clearRect === 'function') ctx.clearRect(0, 0, w, h);
    return;
  }
  ctx.fillStyle = bg.color;
  ctx.fillRect(0, 0, w, h);
  const tile = bg.texture ? getTile(bg.texture) : null;
  if (tile) {
    const pattern = ctx.createPattern(tile, 'repeat');
    applyPatternScale(pattern, scale);
    ctx.fillStyle = pattern;
    ctx.fillRect(0, 0, w, h);
  }
  if (bg.vignette) {
    const g = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.3, w / 2, h / 2, Math.hypot(w, h) * 0.56);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(1, `rgba(${bg.vignetteColor || '0,0,0'},${bg.vignette})`);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  }
}

/**
 * Lay a texture over the finished frame (canvas weave / linen / watercolour grain).
 * Caches the scaled CanvasPattern per context to avoid per-frame allocations at 60 fps.
 */
export function paintOverlay(ctx, w, h, overlay, scale = 1) {
  const tile = overlay.strength > 0 ? getTile(overlay.texture) : null;
  if (!tile) return;
  const key = `${overlay.texture}|${scale.toFixed(3)}`;
  let entry = overlayPatternCache.get(ctx);
  if (!entry || entry.key !== key) {
    const pattern = ctx.createPattern(tile, 'repeat');
    applyPatternScale(pattern, scale);
    entry = { key, pattern };
    overlayPatternCache.set(ctx, entry);
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = Math.min(1, overlay.strength);
  ctx.globalCompositeOperation = overlay.blend || 'overlay';
  ctx.fillStyle = entry.pattern;
  ctx.fillRect(0, 0, w, h);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
}

/**
 * A repeating pattern of coloured grains with integer tile dimensions and LRU eviction
 * (prevents unbounded GPU canvas growth while dragging colour pickers).
 */
export function createGrainPattern(ctx, color, density = 0.7, cell = 2) {
  const cSize = Math.max(1, Math.round(cell));
  const key = `${color.toLowerCase()}|${density}|${cSize}`;
  let tile = grainCache.get(key);
  if (tile) {
    // Refresh LRU order
    grainCache.delete(key);
    grainCache.set(key, tile);
  } else {
    const cells = Math.max(8, Math.round(128 / cSize));
    const size = cells * cSize; // strictly integer multiple of cell -> zero OOB writes or seams
    const small = makeCanvas(cells, cells);
    const sctx = small.getContext('2d');
    const img = sctx.createImageData(cells, cells);
    const rand = mulberry32(2024 + Math.round(density * 100) + cSize);
    const [r, g, b] = hexToRgb(color);
    const total = cells * cells;
    for (let i = 0; i < total; i++) {
      const o = i * 4;
      img.data[o] = r; img.data[o + 1] = g; img.data[o + 2] = b;
      img.data[o + 3] = rand() < density ? 235 + rand() * 20 : rand() * 70;
    }
    sctx.putImageData(img, 0, 0);
    tile = makeCanvas(size, size);
    const tctx = tile.getContext('2d');
    tctx.imageSmoothingEnabled = false;
    tctx.drawImage(small, 0, 0, size, size);
    small.width = 0;
    small.height = 0;
    grainCache.set(key, tile);
    while (grainCache.size > MAX_GRAIN_TILES) {
      const oldestKey = grainCache.keys().next().value;
      grainCache.delete(oldestKey);
    }
  }
  return ctx.createPattern(tile, 'repeat');
}
