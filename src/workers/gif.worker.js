/**
 * Web Worker for GIF export: median-cut palette generation, perceptual quantisation with
 * optional Bayer 4x4 dithering, frame differencing, and flat-table LZW encoding run here
 * so the UI never freezes during GIF creation.
 */
import { medianCut, makeQuantizer, GifEncoder } from '../core/gif.js';

self.onmessage = (event) => {
  try {
    const { width, height, frames, delays, samples, loop, dither } = event.data || {};
    self.postMessage({ type: 'progress', fraction: 0.05, label: 'Building colour palette' });
    const palette = medianCut(samples, 255);
    const quantizer = makeQuantizer(palette);
    const encoder = new GifEncoder({ width, height, palette, loop: loop ? 0 : null });

    const total = frames.length;
    const qOpts = dither > 0 ? { width, height, dither } : null;
    for (let k = 0; k < total; k++) {
      const indices = quantizer.quantize(frames[k], width * height, qOpts);
      encoder.addFrame(indices, delays[k]);
      self.postMessage({ type: 'progress', fraction: 0.1 + 0.88 * ((k + 1) / total), label: `Encoding frame ${k + 1} of ${total}` });
    }
    const bytes = encoder.finish().slice(); // own clean ArrayBuffer for transfer
    self.postMessage({ type: 'done', bytes, encodedFrames: encoder.encodedFrames }, [bytes.buffer]);
  } catch (err) {
    self.postMessage({ type: 'error', message: String((err && err.message) || err) });
  }
};
