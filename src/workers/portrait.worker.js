/**
 * Web Worker for Artist Portrait mode: runs luminance conversion, Scharr/Canny contours,
 * smoothed structure-tensor flow, and 3-tier cross-hatching completely off the main thread.
 */
import { toGrayscale, resizeGray } from '../core/grayscale.js';
import { analyzePortrait } from '../core/hatch.js';
import { packPortrait } from '../core/portraitCodec.js';

self.onmessage = async (event) => {
  try {
    const { rgba, srcWidth, srcHeight, width, height, options } = event.data;
    self.postMessage({ type: 'progress', fraction: 0.02, label: 'Preparing portrait tonal map' });
    const fullGray = toGrayscale(rgba, srcWidth, srcHeight);
    const gray = srcWidth === width && srcHeight === height
      ? fullGray
      : resizeGray(fullGray, srcWidth, srcHeight, width, height);

    const result = await analyzePortrait(gray, width, height, options, {
      yieldToUI: false,
      onProgress: (fraction, label) => {
        self.postMessage({ type: 'progress', fraction: 0.04 + 0.96 * fraction, label });
      },
    });
    const packed = packPortrait(result);
    self.postMessage(
      { type: 'done', width: result.width, height: result.height, packed },
      [packed.counts.buffer, packed.lengths.buffer, packed.coords.buffer]
    );
  } catch (err) {
    self.postMessage({ type: 'error', message: String((err && err.message) || err) });
  }
};
