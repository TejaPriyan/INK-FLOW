/**
 * Web Worker for String Art: target preparation (inner-hull crop/resize + masked enhance)
 * AND the 3x-faster multiplicative greedy thread solver, with incremental resume support.
 */
import { planesFromRGBA, resizeGray } from '../core/grayscale.js';
import { enhance } from '../core/tone.js';
import { solveStringArt } from '../core/stringArt.js';

function buildTargetsInWorker({ rgba, srcWidth, srcHeight, size, marginPx, shape, threadMode, contrast }) {
  const side = Math.min(srcWidth, srcHeight);
  const ox = Math.floor((srcWidth - side) / 2);
  const oy = Math.floor((srcHeight - side) / 2);
  const full = planesFromRGBA(rgba, srcWidth, srcHeight);

  // Map the square photo into the INNER nail hull [m0 .. size-m0] so zero photo border is lost!
  const m0 = Math.max(0, Math.floor(marginPx));
  const inner = Math.max(16, size - 2 * m0);
  const square = {};
  for (const key of ['r', 'g', 'b']) {
    const crop = new Float32Array(side * side);
    for (let y = 0; y < side; y++) {
      crop.set(full[key].subarray((y + oy) * srcWidth + ox, (y + oy) * srcWidth + ox + side), y * side);
    }
    square[key] = resizeGray(crop, side, side, inner, inner);
  }

  const count = threadMode === 'cmy' || threadMode === 'rgb' ? 3 : 1;
  const maps = Array.from({ length: count }, () => new Float32Array(size * size));
  const mask = new Uint8Array(size * size);
  const radius = size / 2 - marginPx;
  const r2 = radius * radius;
  const cx = size / 2;
  const cy = size / 2;

  for (let iy = 0; iy < inner; iy++) {
    const wy = m0 + iy;
    const dy = wy + 0.5 - cy;
    const inRow = iy * inner;
    const outRow = wy * size;
    for (let ix = 0; ix < inner; ix++) {
      const wx = m0 + ix;
      if (shape === 'circle') {
        const dx = wx + 0.5 - cx;
        if (dx * dx + dy * dy > r2) continue;
      }
      const si = inRow + ix;
      const di = outRow + wx;
      mask[di] = 1;
      const r = square.r[si], g = square.g[si], b = square.b[si];
      if (threadMode === 'black' || threadMode === 'sepia') {
        maps[0][di] = 1 - (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
      } else if (threadMode === 'white') {
        maps[0][di] = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
      } else if (threadMode === 'cmy') {
        maps[0][di] = 1 - r / 255;
        maps[1][di] = 1 - g / 255;
        maps[2][di] = 1 - b / 255;
      } else {
        maps[0][di] = r / 255;
        maps[1][di] = g / 255;
        maps[2][di] = b / 255;
      }
    }
  }
  const local = 0.4 + 1.6 * (contrast / 100);
  for (const map of maps) enhance(map, size, size, { contrast, local, mask });
  return maps;
}

self.onmessage = (event) => {
  try {
    const data = event.data || {};
    const { size, nailsX, nailsY, options } = data;
    let targets = data.targets;
    if (!targets && data.rgba) {
      self.postMessage({ type: 'progress', fraction: 0.02, label: 'Preparing the target image' });
      targets = buildTargetsInWorker(data);
    }
    const result = solveStringArt(
      { targets, size, nailsX, nailsY },
      { ...options, mutateTargets: true, keepState: true },
      (fraction, label) => {
        self.postMessage({ type: 'progress', fraction: 0.05 + 0.95 * fraction, label });
      }
    );
    const transfers = [result.lines.buffer];
    const state = result.state;
    if (state) {
      for (const a of state.cur) transfers.push(a.buffer);
      for (const a of state.used) transfers.push(a.buffer);
      for (const a of state.targets) transfers.push(a.buffer);
      transfers.push(state.current.buffer);
    }
    self.postMessage(
      { type: 'done', lines: result.lines, count: result.count, exhausted: result.exhausted, state },
      transfers
    );
  } catch (err) {
    self.postMessage({ type: 'error', message: String((err && err.message) || err) });
  }
};
