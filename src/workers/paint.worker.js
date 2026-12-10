/**
 * Web Worker for Painter mode: runs pixel preprocessing (planesFromRGBA + 3x resize),
 * the upgraded Hertzmann painterly solver, and optional loose charcoal underdrawing
 * extraction off the main thread (`yieldToUI: false`).
 */
import { planesFromRGBA, resizeGray } from '../core/grayscale.js';
import { paintImage, extractUnderdrawing } from '../core/painter.js';
import { packLayers, packUnderdrawing } from '../core/painterCodec.js';

self.onmessage = async (event) => {
  try {
    const data = event.data || {};
    const { width, height, options } = data;
    let planes = data.planes;
    if (!planes && data.rgba) {
      self.postMessage({ type: 'progress', fraction: 0.01, label: 'Reading colours' });
      const full = planesFromRGBA(data.rgba, data.srcWidth, data.srcHeight);
      planes = {
        r: resizeGray(full.r, data.srcWidth, data.srcHeight, width, height),
        g: resizeGray(full.g, data.srcWidth, data.srcHeight, width, height),
        b: resizeGray(full.b, data.srcWidth, data.srcHeight, width, height),
      };
    }
    const result = await paintImage(planes, width, height, options, {
      yieldToUI: false,
      onProgress: (fraction, label) => self.postMessage({ type: 'progress', fraction: 0.03 + 0.93 * fraction, label }),
    });
    const packed = packLayers(result.layers);
    const underdrawing = packUnderdrawing(extractUnderdrawing(planes, width, height));
    self.postMessage(
      { type: 'done', packed, underdrawing, error: result.error, strokeCount: result.strokeCount },
      [
        packed.pts.buffer,
        packed.colors.buffer,
        packed.lengths.buffer,
        packed.layerCounts.buffer,
        packed.layerRadii.buffer,
        underdrawing.lengths.buffer,
        underdrawing.coords.buffer,
      ]
    );
  } catch (err) {
    self.postMessage({ type: 'error', message: String((err && err.message) || err) });
  }
};
