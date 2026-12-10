/**
 * Single-channel (grayscale) image helpers. All buffers are Float32Array in 0..255.
 * Everything here is pure typed-array code, so it also runs in Node and workers.
 */

/**
 * RGBA bytes -> luminance (Rec. 709). Transparent pixels are composited on white.
 * @param {Uint8ClampedArray|Uint8Array} rgba
 */
export function toGrayscale(rgba, width, height) {
  const n = width * height;
  const out = new Float32Array(n);
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const a = rgba[p + 3] / 255;
    const inv = 255 * (1 - a);
    const r = rgba[p] * a + inv;
    const g = rgba[p + 1] * a + inv;
    const b = rgba[p + 2] * a + inv;
    out[i] = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  return out;
}

/** Split interleaved RGBA bytes into three float planes (0..255), compositing alpha on white. */
export function planesFromRGBA(rgba, w, h) {
  const n = w * h;
  const r = new Float32Array(n);
  const g = new Float32Array(n);
  const b = new Float32Array(n);
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const alpha = rgba[p + 3];
    if (alpha === 255) {
      r[i] = rgba[p];
      g[i] = rgba[p + 1];
      b[i] = rgba[p + 2];
    } else {
      const a = alpha / 255;
      const inv = 255 * (1 - a);
      r[i] = rgba[p] * a + inv;
      g[i] = rgba[p + 1] * a + inv;
      b[i] = rgba[p + 2] * a + inv;
    }
  }
  return { r, g, b };
}

/**
 * Per-destination-pixel source ranges and normalised weights for one axis:
 *  - downscaling (`dstLen <= srcLen`): exact area-average box filter
 *  - upscaling   (`dstLen > srcLen`):  smooth linear interpolation
 */
function axisWeights(srcLen, dstLen) {
  const starts = new Int32Array(dstLen);
  const offsets = new Int32Array(dstLen + 1);
  const weights = [];
  if (dstLen > srcLen && srcLen > 1) {
    const scale = srcLen / dstLen;
    for (let d = 0; d < dstLen; d++) {
      const pos = (d + 0.5) * scale - 0.5;
      const clamped = pos < 0 ? 0 : pos > srcLen - 1 ? srcLen - 1 : pos;
      const i0 = Math.floor(clamped);
      const i1 = Math.min(srcLen - 1, i0 + 1);
      const t = clamped - i0;
      starts[d] = i0;
      offsets[d] = weights.length;
      if (i0 === i1) {
        weights.push(1);
      } else {
        weights.push(1 - t, t);
      }
    }
    offsets[dstLen] = weights.length;
    return { starts, offsets, weights: Float32Array.from(weights) };
  }
  const scale = srcLen / dstLen;
  for (let d = 0; d < dstLen; d++) {
    const a = d * scale;
    const b = a + scale;
    const i0 = Math.floor(a);
    const i1 = Math.min(srcLen, Math.ceil(b));
    starts[d] = i0;
    offsets[d] = weights.length;
    let sum = 0;
    for (let i = i0; i < i1; i++) {
      const w = Math.min(i + 1, b) - Math.max(i, a);
      weights.push(w);
      sum += w;
    }
    for (let k = offsets[d]; k < weights.length; k++) weights[k] /= sum;
  }
  offsets[dstLen] = weights.length;
  return { starts, offsets, weights: Float32Array.from(weights) };
}

/**
 * Separable resize: exact area-average box filter for downscaling, bilinear for upscaling.
 * Returns the input untouched when the size does not change.
 */
export function resizeGray(src, sw, sh, dw, dh) {
  if (sw === dw && sh === dh) return src;
  const hx = axisWeights(sw, dw);
  const tmp = new Float32Array(dw * sh);
  for (let y = 0; y < sh; y++) {
    const row = y * sw;
    const outRow = y * dw;
    for (let x = 0; x < dw; x++) {
      let acc = 0;
      let wi = hx.offsets[x];
      const start = hx.starts[x] + row;
      const end = hx.offsets[x + 1];
      for (let k = 0; wi < end; k++, wi++) acc += src[start + k] * hx.weights[wi];
      tmp[outRow + x] = acc;
    }
  }
  const vy = axisWeights(sh, dh);
  const out = new Float32Array(dw * dh);
  for (let y = 0; y < dh; y++) {
    const outRow = y * dw;
    let wi = vy.offsets[y];
    const end = vy.offsets[y + 1];
    for (let k = 0; wi < end; k++, wi++) {
      const w = vy.weights[wi];
      const srcRow = (vy.starts[y] + k) * dw;
      for (let x = 0; x < dw; x++) out[outRow + x] += tmp[srcRow + x] * w;
    }
  }
  return out;
}

/**
 * Approximate p-th percentile (p in 0..1) of non-negative values using a histogram.
 * O(n) and allocation-light. Clamps strictly within [0, max] and safely ignores NaN/negatives.
 * @param {Float32Array} values
 * @param {number} p
 * @param {{mask?: Uint8Array, nonZeroOnly?: boolean}} [opts]
 */
export function percentile(values, p, { mask = null, nonZeroOnly = false } = {}) {
  const n = values.length;
  if (n === 0) return 0;
  let max = 0;
  let count = 0;
  for (let i = 0; i < n; i++) {
    if (mask && !mask[i]) continue;
    const v = values[i];
    if (!(v >= 0)) continue;
    if (nonZeroOnly && v === 0) continue;
    if (v > max) max = v;
    count++;
  }
  if (max <= 0 || count === 0) return 0;
  const clampedP = p <= 0 ? 0 : p >= 1 ? 1 : p;
  if (clampedP === 1) return max;
  const BINS = 2048;
  const hist = new Uint32Array(BINS);
  const k = (BINS - 1) / max;
  let zeros = 0;
  for (let i = 0; i < n; i++) {
    if (mask && !mask[i]) continue;
    const v = values[i];
    if (!(v >= 0)) continue;
    if (nonZeroOnly && v === 0) continue;
    if (v === 0) {
      zeros++;
      hist[0]++;
    } else {
      const b = Math.min(BINS - 1, Math.round(v * k));
      hist[b]++;
    }
  }
  const target = clampedP * count;
  if (zeros >= target && target > 0) return 0;
  if (clampedP === 0) {
    for (let b = 0; b < BINS; b++) if (hist[b] > 0) return (b / (BINS - 1)) * max;
    return 0;
  }
  let acc = 0;
  for (let b = 0; b < BINS; b++) {
    acc += hist[b];
    if (acc >= target) return Math.min(max, (b / (BINS - 1)) * max);
  }
  return max;
}
