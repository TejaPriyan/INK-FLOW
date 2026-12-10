/**
 * Gaussian blur for single-channel Float32Array images.
 *  - small sigma  -> exact separable convolution with edge clamping
 *  - large sigma  -> three successive box blurs (accurate to a few percent, O(n) per pass)
 */

const EXACT_SIGMA_LIMIT = 3.5;

/** Normalised 1-D Gaussian kernel with radius ceil(3 sigma). */
export function gaussianKernel(sigma) {
  if (!(sigma > 0)) return Float32Array.of(1);
  const radius = Math.max(1, Math.ceil(sigma * 3));
  const kernel = new Float32Array(radius * 2 + 1);
  let sum = 0;
  for (let i = -radius; i <= radius; i++) {
    const v = Math.exp(-(i * i) / (2 * sigma * sigma));
    kernel[i + radius] = v;
    sum += v;
  }
  for (let i = 0; i < kernel.length; i++) kernel[i] /= sum;
  return kernel;
}

function convolveRows(src, dst, w, h, kernel) {
  const r = (kernel.length - 1) >> 1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let acc = 0;
      if (x >= r && x < w - r) {
        for (let i = -r; i <= r; i++) acc += src[row + x + i] * kernel[i + r];
      } else {
        for (let i = -r; i <= r; i++) {
          let xx = x + i;
          if (xx < 0) xx = 0;
          else if (xx >= w) xx = w - 1;
          acc += src[row + xx] * kernel[i + r];
        }
      }
      dst[row + x] = acc;
    }
  }
}

function convolveCols(src, dst, w, h, kernel) {
  const r = (kernel.length - 1) >> 1;
  dst.fill(0);
  for (let y = 0; y < h; y++) {
    const outRow = y * w;
    for (let i = -r; i <= r; i++) {
      let yy = y + i;
      if (yy < 0) yy = 0;
      else if (yy >= h) yy = h - 1;
      const weight = kernel[i + r];
      const srcRow = yy * w;
      for (let x = 0; x < w; x++) dst[outRow + x] += src[srcRow + x] * weight;
    }
  }
}

/** Box sizes whose 3-fold convolution approximates a Gaussian of the given sigma. */
function boxSizes(sigma, passes) {
  const ideal = Math.sqrt((12 * sigma * sigma) / passes + 1);
  let lower = Math.floor(ideal);
  if (lower % 2 === 0) lower--;
  const upper = lower + 2;
  const m = Math.round(
    (12 * sigma * sigma - passes * lower * lower - 4 * passes * lower - 3 * passes) / (-4 * lower - 4)
  );
  const sizes = [];
  for (let i = 0; i < passes; i++) sizes.push(i < m ? lower : upper);
  return sizes;
}

/** Running-sum box blur along rows with clamped edges. `r` must satisfy 2r < width. */
function boxRows(src, dst, w, h, r) {
  const inv = 1 / (r + r + 1);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    const first = src[row];
    const last = src[row + w - 1];
    let acc = (r + 1) * first;
    for (let j = 0; j < r; j++) acc += src[row + j];
    for (let j = 0; j <= r; j++) {
      acc += src[row + j + r] - first;
      dst[row + j] = acc * inv;
    }
    for (let j = r + 1; j < w - r; j++) {
      acc += src[row + j + r] - src[row + j - r - 1];
      dst[row + j] = acc * inv;
    }
    for (let j = w - r; j < w; j++) {
      acc += last - src[row + j - r - 1];
      dst[row + j] = acc * inv;
    }
  }
}

/**
 * Cache-friendly row-major running-sum box blur along columns with clamped edges.
 * Keeps every memory access sequential across rows instead of striding vertically by `w`.
 */
function boxCols(src, dst, w, h, r, acc) {
  const inv = 1 / (r + r + 1);
  const lastRow = (h - 1) * w;
  for (let x = 0; x < w; x++) acc[x] = (r + 1) * src[x];
  for (let j = 0; j < r; j++) {
    const row = j * w;
    for (let x = 0; x < w; x++) acc[x] += src[row + x];
  }
  for (let j = 0; j <= r; j++) {
    const addRow = (j + r) * w;
    const outRow = j * w;
    for (let x = 0; x < w; x++) {
      const v = acc[x] + src[addRow + x] - src[x];
      acc[x] = v;
      dst[outRow + x] = v * inv;
    }
  }
  for (let j = r + 1; j < h - r; j++) {
    const addRow = (j + r) * w;
    const subRow = (j - r - 1) * w;
    const outRow = j * w;
    for (let x = 0; x < w; x++) {
      const v = acc[x] + src[addRow + x] - src[subRow + x];
      acc[x] = v;
      dst[outRow + x] = v * inv;
    }
  }
  for (let j = h - r; j < h; j++) {
    const subRow = (j - r - 1) * w;
    const outRow = j * w;
    for (let x = 0; x < w; x++) {
      const v = acc[x] + src[lastRow + x] - src[subRow + x];
      acc[x] = v;
      dst[outRow + x] = v * inv;
    }
  }
}

function blurByBoxes(src, w, h, sigma) {
  const maxRX = (w - 1) >> 1;
  const maxRY = (h - 1) >> 1;
  let a = Float32Array.from(src);
  let b = new Float32Array(src.length);
  const colAcc = new Float64Array(w);
  for (const size of boxSizes(sigma, 3)) {
    const half = (size - 1) >> 1;
    const rx = Math.min(half, maxRX);
    const ry = Math.min(half, maxRY);
    if (rx >= 1) {
      boxRows(a, b, w, h, rx);
    } else {
      b.set(a);
    }
    if (ry >= 1) {
      boxCols(b, a, w, h, ry, colAcc);
    } else {
      const swap = a;
      a = b;
      b = swap;
    }
  }
  return a;
}

/**
 * Blur a w*h single-channel image. Returns a new Float32Array.
 * @param {Float32Array} src
 * @param {number} sigma standard deviation in pixels
 */
export function gaussianBlur(src, w, h, sigma) {
  if (!(sigma > 0.05) || w <= 0 || h <= 0) return Float32Array.from(src);
  if (sigma > EXACT_SIGMA_LIMIT && w >= 3 && h >= 3) return blurByBoxes(src, w, h, sigma);
  const kernel = gaussianKernel(sigma);
  const tmp = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  convolveRows(src, tmp, w, h, kernel);
  convolveCols(tmp, out, w, h, kernel);
  return out;
}
