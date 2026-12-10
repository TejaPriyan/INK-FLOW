/**
 * Lightweight binary pack/unpack codec for Painter layers and optional charcoal underdrawing.
 * Kept separate from `core/painter.js` so the main UI bundle never imports the heavy
 * Hertzmann stroke solver when Web Workers are used.
 */

const clampByte = (v) => {
  const r = Math.round(v);
  return r < 0 ? 0 : r > 255 ? 255 : r;
};

/**
 * Flatten layers into typed arrays for zero-copy Web Worker transfer.
 * Clamps colour channels strictly into [0, 255] so float overshoot never wraps modulo 256.
 */
export function packLayers(layers) {
  let strokeCount = 0;
  let floatCount = 0;
  for (const layer of layers) {
    strokeCount += layer.strokes.length;
    for (const s of layer.strokes) floatCount += s.pts.length;
  }
  const layerRadii = new Float32Array(layers.length);
  const layerCounts = new Int32Array(layers.length);
  const colors = new Uint8Array(strokeCount * 3);
  const lengths = new Int32Array(strokeCount);
  const pts = new Float32Array(floatCount);
  let si = 0;
  let offset = 0;
  layers.forEach((layer, li) => {
    layerRadii[li] = layer.radius;
    layerCounts[li] = layer.strokes.length;
    for (const s of layer.strokes) {
      colors[3 * si] = clampByte(s.color[0]);
      colors[3 * si + 1] = clampByte(s.color[1]);
      colors[3 * si + 2] = clampByte(s.color[2]);
      lengths[si] = s.pts.length;
      pts.set(s.pts, offset);
      offset += s.pts.length;
      si++;
    }
  });
  return { layerRadii, layerCounts, colors, lengths, pts };
}

/** Inverse of packLayers(); stroke points become zero-copy views into the packed buffer. */
export function unpackLayers({ layerRadii, layerCounts, colors, lengths, pts }) {
  const layers = [];
  let si = 0;
  let offset = 0;
  for (let li = 0; li < layerRadii.length; li++) {
    const strokes = [];
    for (let k = 0; k < layerCounts[li]; k++, si++) {
      strokes.push({
        color: [colors[3 * si], colors[3 * si + 1], colors[3 * si + 2]],
        pts: pts.subarray(offset, offset + lengths[si]),
      });
      offset += lengths[si];
    }
    layers.push({ radius: layerRadii[li], strokes });
  }
  return layers;
}

/** Pack an array of Float32Array underdrawing contours for zero-copy transfer. */
export function packUnderdrawing(strokes) {
  const lengths = new Int32Array(strokes.length);
  let total = 0;
  for (let i = 0; i < strokes.length; i++) {
    lengths[i] = strokes[i].length;
    total += strokes[i].length;
  }
  const coords = new Float32Array(total);
  let off = 0;
  for (let i = 0; i < strokes.length; i++) {
    coords.set(strokes[i], off);
    off += strokes[i].length;
  }
  return { lengths, coords };
}

/** Inverse of packUnderdrawing(). */
export function unpackUnderdrawing(packed) {
  if (!packed || !packed.lengths) return [];
  const { lengths, coords } = packed;
  const out = new Array(lengths.length);
  let off = 0;
  for (let i = 0; i < lengths.length; i++) {
    const len = lengths[i];
    out[i] = coords.subarray(off, off + len);
    off += len;
  }
  return out;
}
