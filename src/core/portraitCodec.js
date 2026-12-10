/**
 * Compact typed-array codec for Portrait Artist mode stroke groups.
 * Kept separate from `core/hatch.js` so the main bundle never pulls in the heavy
 * hatching/contour engine when Web Workers are available.
 */

export const PORTRAIT_GROUPS = [
  'lightContours',
  'contours',
  'hatch1',
  'hatch2',
  'hatch3',
  'darkAccents',
  'highlights',
];

/**
 * Pack named arrays of Float32Array polylines into two transferable typed arrays.
 * @param {Record<string, Float32Array[]>} groups
 * @returns {{counts: Int32Array, lengths: Int32Array, coords: Float32Array}}
 */
export function packPortrait(groups) {
  const counts = new Int32Array(PORTRAIT_GROUPS.length);
  let totalStrokes = 0;
  let totalCoords = 0;
  for (let g = 0; g < PORTRAIT_GROUPS.length; g++) {
    const arr = groups[PORTRAIT_GROUPS[g]] || [];
    counts[g] = arr.length;
    totalStrokes += arr.length;
    for (let i = 0; i < arr.length; i++) totalCoords += arr[i].length;
  }
  const lengths = new Int32Array(totalStrokes);
  const coords = new Float32Array(totalCoords);
  let si = 0;
  let ci = 0;
  for (let g = 0; g < PORTRAIT_GROUPS.length; g++) {
    const arr = groups[PORTRAIT_GROUPS[g]] || [];
    for (let i = 0; i < arr.length; i++) {
      const pts = arr[i];
      lengths[si++] = pts.length;
      coords.set(pts, ci);
      ci += pts.length;
    }
  }
  return { counts, lengths, coords };
}

/**
 * Unpack transferable buffers back into `{ lightContours, contours, hatch1, ... }`.
 * @param {{counts: Int32Array, lengths: Int32Array, coords: Float32Array}} packed
 */
export function unpackPortrait(packed) {
  const { counts, lengths, coords } = packed;
  const out = {};
  let si = 0;
  let ci = 0;
  for (let g = 0; g < PORTRAIT_GROUPS.length; g++) {
    const n = counts[g] || 0;
    const arr = new Array(n);
    for (let i = 0; i < n; i++) {
      const len = lengths[si++];
      arr[i] = coords.subarray(ci, ci + len);
      ci += len;
    }
    out[PORTRAIT_GROUPS[g]] = arr;
  }
  return out;
}
