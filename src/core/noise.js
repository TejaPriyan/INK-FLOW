/**
 * Small deterministic randomness toolkit: a seeded PRNG and 2D Perlin noise.
 * Seeded on purpose: the same image + settings always produce the same drawing.
 */

/** mulberry32: tiny, fast, good-quality 32-bit PRNG. Returns floats in [0, 1). */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Eight unit gradient vectors at 45 degree steps (no directional bias).
const SQ = Math.SQRT1_2;
const GRAD_X = new Float32Array([1, SQ, 0, -SQ, -1, -SQ, 0, SQ]);
const GRAD_Y = new Float32Array([0, SQ, 1, SQ, 0, -SQ, -1, -SQ]);

const fade = (t) => t * t * t * (t * (t * 6 - 15) + 10);

/**
 * Create a 2D Perlin noise function. The result is roughly within [-1, 1],
 * smooth, and has a feature size of about 1 unit.
 * @param {number} [seed]
 * @returns {(x: number, y: number) => number}
 */
export function createNoise2D(seed = 1) {
  const rand = mulberry32(seed);
  const p = new Uint8Array(256);
  for (let i = 0; i < 256; i++) p[i] = i;
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const tmp = p[i];
    p[i] = p[j];
    p[j] = tmp;
  }
  const perm = new Uint8Array(512);
  for (let i = 0; i < 512; i++) perm[i] = p[i & 255];

  return function noise2(x, y) {
    const fx = Math.floor(x);
    const fy = Math.floor(y);
    const xi = fx & 255;
    const yi = fy & 255;
    const dx = x - fx;
    const dy = y - fy;
    const u = fade(dx);
    const v = fade(dy);

    const a = perm[perm[xi] + yi] & 7;
    const b = perm[perm[xi + 1] + yi] & 7;
    const c = perm[perm[xi] + yi + 1] & 7;
    const d = perm[perm[xi + 1] + yi + 1] & 7;

    const n00 = GRAD_X[a] * dx + GRAD_Y[a] * dy;
    const n10 = GRAD_X[b] * (dx - 1) + GRAD_Y[b] * dy;
    const n01 = GRAD_X[c] * dx + GRAD_Y[c] * (dy - 1);
    const n11 = GRAD_X[d] * (dx - 1) + GRAD_Y[d] * (dy - 1);

    const nx0 = n00 + u * (n10 - n00);
    const nx1 = n01 + u * (n11 - n01);
    return (nx0 + v * (nx1 - nx0)) * Math.SQRT2;
  };
}

/**
 * Fractal Brownian motion: several octaves of a noise function, normalised to ~[-1, 1].
 * @param {(x: number, y: number) => number} noise2
 */
export function fbm2(noise2, x, y, octaves = 3, lacunarity = 2, gain = 0.5) {
  if (octaves <= 0) return 0;
  let amp = 1;
  let freq = 1;
  let sum = 0;
  let norm = 0;
  for (let o = 0; o < octaves; o++) {
    sum += amp * noise2(x * freq, y * freq);
    norm += amp;
    amp *= gain;
    freq *= lacunarity;
  }
  return norm > 0 ? sum / norm : 0;
}
