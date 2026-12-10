/**
 * Web Worker for Sketch Replay & Whiteboard outline analysis:
 * grayscale -> resize -> Gaussian blur -> Scharr gradients -> interpolated NMS ->
 * hysteresis -> elbow-thinned tracing -> Taubin + RDP + corner-preserving smoothing ->
 * 2-opt stroke ordering, all off the main thread.
 */
import { toGrayscale, resizeGray } from '../core/grayscale.js';
import { gaussianBlur } from '../core/blur.js';
import { sobel, nonMaxSuppression, hysteresis, cannyThresholds } from '../core/canny.js';
import { tracePaths } from '../core/tracePaths.js';
import { simplifyRDP, smoothPolyline, smoothKeepCorners, polylineLength } from '../core/simplify.js';
import { orderStrokes } from '../core/order.js';

const BLUR_SIGMA = 1.4;
const MAX_STROKES = 14000;
const lerp = (a, b, t) => a + (b - a) * t;

self.onmessage = (event) => {
  try {
    const { rgba, srcWidth, srcHeight, aw, ah, detail, edgeThreshold } = event.data || {};
    const d = detail / 100;

    self.postMessage({ type: 'progress', fraction: 0.04, label: 'Reading pixels' });
    let gray = toGrayscale(rgba, srcWidth, srcHeight);
    if (aw !== srcWidth || ah !== srcHeight) gray = resizeGray(gray, srcWidth, srcHeight, aw, ah);

    self.postMessage({ type: 'progress', fraction: 0.16, label: 'Smoothing noise' });
    const blurred = gaussianBlur(gray, aw, ah, BLUR_SIGMA);

    self.postMessage({ type: 'progress', fraction: 0.28, label: 'Measuring gradients' });
    const { gx, gy, mag } = sobel(blurred, aw, ah);

    self.postMessage({ type: 'progress', fraction: 0.42, label: 'Thinning edges' });
    const nms = nonMaxSuppression(gx, gy, mag, aw, ah);

    self.postMessage({ type: 'progress', fraction: 0.52, label: 'Linking edges' });
    const { low, high } = cannyThresholds(mag, edgeThreshold / 100);
    const edges = hysteresis(nms, aw, ah, low, high);

    self.postMessage({ type: 'progress', fraction: 0.62, label: 'Tracing strokes' });
    const raw = tracePaths(edges, aw, ah, { minPixels: 4 });

    self.postMessage({ type: 'progress', fraction: 0.74, label: 'Simplifying lines' });
    const epsilon = lerp(1.4, 0.55, d);
    const minLength = lerp(16, 6, d);
    let strokes = [];
    for (const path of raw) {
      const smooth = smoothKeepCorners(simplifyRDP(smoothPolyline(path, 2), epsilon), 2, 35);
      if (polylineLength(smooth) >= minLength) strokes.push(smooth);
    }
    if (strokes.length > MAX_STROKES) {
      strokes = strokes
        .map((s) => ({ s, len: polylineLength(s) }))
        .sort((a, b) => b.len - a.len)
        .slice(0, MAX_STROKES)
        .map((e) => e.s);
    }

    self.postMessage({ type: 'progress', fraction: 0.86, label: 'Ordering strokes' });
    const ordered = orderStrokes(strokes, aw, ah);

    // Pack into two flat typed arrays for zero-copy transfer.
    let floatCount = 0;
    for (const s of ordered) floatCount += s.length;
    const lengths = new Int32Array(ordered.length);
    const pts = new Float32Array(floatCount);
    let off = 0;
    for (let i = 0; i < ordered.length; i++) {
      lengths[i] = ordered[i].length;
      pts.set(ordered[i], off);
      off += ordered[i].length;
    }

    self.postMessage({ type: 'progress', fraction: 1, label: 'Done' });
    self.postMessage({ type: 'done', width: aw, height: ah, lengths, pts }, [lengths.buffer, pts.buffer]);
  } catch (err) {
    self.postMessage({ type: 'error', message: String((err && err.message) || err) });
  }
};
