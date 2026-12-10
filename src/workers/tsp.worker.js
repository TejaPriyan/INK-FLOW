/**
 * Web Worker for One-Line Art: grayscale/resize/blur/density preprocessing + weighted
 * over-relaxed Lloyd stippling + deterministic TSP + Or-opt route, all off the main thread.
 */
import { toGrayscale, resizeGray } from '../core/grayscale.js';
import { gaussianBlur } from '../core/blur.js';
import { buildDensity } from '../core/tone.js';
import { solveStippleTour } from '../core/stippleTour.js';

self.onmessage = (event) => {
  try {
    const data = event.data || {};
    const { width, height, options } = data;
    let density = data.density;
    if (!density && data.rgba) {
      self.postMessage({ type: 'progress', fraction: 0.02, label: 'Measuring tones' });
      let gray = toGrayscale(data.rgba, data.srcWidth, data.srcHeight);
      if (width !== data.srcWidth || height !== data.srcHeight) {
        gray = resizeGray(gray, data.srcWidth, data.srcHeight, width, height);
      }
      gray = gaussianBlur(gray, width, height, 0.9);
      density = buildDensity(gray, width, height, data.densityOptions);
    }
    const { xy, order } = solveStippleTour({ density, width, height }, options, (fraction, label) => {
      self.postMessage({ type: 'progress', fraction: 0.05 + 0.95 * fraction, label });
    });
    self.postMessage({ type: 'done', xy, order }, [xy.buffer, order.buffer]);
  } catch (err) {
    self.postMessage({ type: 'error', message: String((err && err.message) || err) });
  }
};
