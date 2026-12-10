/**
 * Video export (Upgraded):
 *   - Resolution-appropriate H.264 codec levels (Level 4.0/5.0 for 720p/1080p/2560px instead
 *     of SD Level 3.0 `avc1.42E01E`)
 *   - Social framing presets: Original, Square (1:1), Vertical Reels/Shorts (9:16), Widescreen (16:9)
 *   - Fixes resource leaks when `captureStream()` / `MediaRecorder` throws
 *   - Wires `recorder.onerror` and `signal.addEventListener('abort')` immediately into the loop
 *   - Rejects empty 0-byte Blobs, avoids static hold re-renders, waits 1 frame before stop()
 */
import { Renderer } from '../engine/renderer.js';
import { CancelledError } from '../core/job.js';

const MP4_CANDIDATES = [
  'video/mp4;codecs=avc1.640028', // High Profile Level 4.0 (1080p compliant)
  'video/mp4;codecs=avc1.4D0028', // Main Profile Level 4.0
  'video/mp4;codecs=avc1.42E028', // Constrained Baseline Level 4.0
  'video/mp4;codecs=avc1.64001F', // High Profile Level 3.1 (720p)
  'video/mp4;codecs=avc1.4D001F', // Main Profile Level 3.1
  'video/mp4;codecs=avc1',
  'video/mp4',
];

const WEBM_CANDIDATES = [
  'video/webm;codecs=vp9',
  'video/webm;codecs=vp8',
  'video/webm',
];

const FORMATS = [
  { id: 'mp4', label: 'MP4', ext: 'mp4', candidates: MP4_CANDIDATES },
  { id: 'webm', label: 'WebM', ext: 'webm', candidates: WEBM_CANDIDATES },
];

const ASPECT_RATIOS = {
  original: null,
  '1:1': 1,
  '9:16': 9 / 16,
  '16:9': 16 / 9,
};

/** Which recording formats can this browser produce? */
export function videoSupport() {
  const ok =
    typeof MediaRecorder !== 'undefined' &&
    typeof MediaRecorder.isTypeSupported === 'function' &&
    typeof HTMLCanvasElement !== 'undefined' &&
    typeof HTMLCanvasElement.prototype.captureStream === 'function';
  if (!ok) return { supported: false, formats: [] };
  const formats = FORMATS.map((f) => ({ ...f, mime: f.candidates.find((m) => MediaRecorder.isTypeSupported(m)) })).filter((f) => f.mime);
  return { supported: formats.length > 0, formats };
}

/** Video frame size for a drawing + resolution + optional framing aspect ratio. Always even >= 2. */
export function frameSize(drawing, resolution, aspect = 'original') {
  const ar = ASPECT_RATIOS[aspect] || drawing.width / Math.max(1, drawing.height);
  let w;
  let h;
  if (ar >= 1) {
    h = resolution;
    w = Math.round(h * ar);
  } else {
    w = resolution;
    h = Math.round(w / ar);
  }
  const long = Math.max(w, h);
  if (long > 2560) {
    w = Math.round((w * 2560) / long);
    h = Math.round((h * 2560) / long);
  }
  return { width: Math.max(2, w & ~1), height: Math.max(2, h & ~1) };
}

/** Pick the highest compliant codec for the target dimensions (Level 5.0 > 1080p, 4.0 for 1080p, etc.). */
function pickMime(chosen, width, height) {
  if (chosen.id !== 'mp4') return chosen.mime;
  const pixels = width * height;
  const preferred = pixels > 2_073_600
    ? ['video/mp4;codecs=avc1.640032', 'video/mp4;codecs=avc1.4D0032', ...MP4_CANDIDATES]
    : MP4_CANDIDATES;
  return preferred.find((m) => MediaRecorder.isTypeSupported(m)) || chosen.mime;
}

const nextFrame = () => new Promise((resolve) => requestAnimationFrame(() => resolve()));

/**
 * Record the drawing.
 * Supports optional social framing (`aspect`: 'original' | '1:1' | '9:16' | '16:9') by
 * compositing the rendered drawing centred inside the framed output canvas.
 */
export async function recordVideo(drawing, options = {}) {
  const {
    resolution = 720,
    aspect = 'original',
    seconds = null,
    speed = 1,
    format = 'auto',
    fps = 30,
    hold = 1.2,
    showPen = true,
    signal,
    onProgress,
    onFrame,
  } = options;

  if (signal && signal.aborted) throw new CancelledError();
  const support = videoSupport();
  if (!support.supported) throw new Error('This browser cannot record video from a canvas. Try a recent Chrome, Edge, Firefox or Safari.');
  const chosen = format === 'auto' ? support.formats[0] : support.formats.find((f) => f.id === format) || support.formats[0];

  const { width, height } = frameSize(drawing, resolution, aspect);
  const mimeType = pickMime(chosen, width, height);
  const total = seconds ? Math.max(2, seconds) : drawing.duration / 1000 / Math.max(0.05, speed) + hold;
  const drawSeconds = Math.max(1, total - hold);

  const framed = aspect !== 'original' && Boolean(ASPECT_RATIOS[aspect]);
  let outCanvas = null;
  let drawCanvas = null;
  let renderer = null;
  let stream = null;
  let recorder = null;
  let raf = 0;

  const cleanup = () => {
    cancelAnimationFrame(raf);
    if (stream) stream.getTracks().forEach((t) => t.stop());
    if (renderer) renderer.destroy();
    if (drawCanvas && drawCanvas !== outCanvas) {
      drawCanvas.width = 0;
      drawCanvas.height = 0;
    }
    if (outCanvas) {
      outCanvas.width = 0;
      outCanvas.height = 0;
    }
  };

  try {
    outCanvas = document.createElement('canvas');
    outCanvas.width = width;
    outCanvas.height = height;

    let outCtx = null;
    let dstX = 0, dstY = 0, dstW = width, dstH = height;
    if (framed) {
      // Fit the drawing inside the social frame with a clean 4% breathing margin on the background colour.
      const pad = Math.round(Math.min(width, height) * 0.04);
      const availW = Math.max(2, width - pad * 2);
      const availH = Math.max(2, height - pad * 2);
      const k = Math.min(availW / drawing.width, availH / drawing.height);
      dstW = Math.max(2, Math.round(drawing.width * k));
      dstH = Math.max(2, Math.round(drawing.height * k));
      dstX = Math.round((width - dstW) / 2);
      dstY = Math.round((height - dstH) / 2);

      drawCanvas = document.createElement('canvas');
      drawCanvas.width = dstW;
      drawCanvas.height = dstH;
      outCtx = outCanvas.getContext('2d', { alpha: false });
      outCtx.fillStyle = (drawing.background && drawing.background.color) || '#ffffff';
      outCtx.fillRect(0, 0, width, height);
    } else {
      drawCanvas = outCanvas;
    }

    renderer = new Renderer(drawCanvas, { showPen, snapshots: false });
    renderer.setDrawing(drawing);

    const paintFrame = (t) => {
      renderer.render(t);
      if (outCtx) outCtx.drawImage(drawCanvas, dstX, dstY, dstW, dstH);
    };

    stream = outCanvas.captureStream(fps);
    const bitrate = Math.min(20_000_000, Math.max(1_500_000, Math.round(width * height * fps * 0.12)));
    recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: bitrate });

    const chunks = [];
    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size) chunks.push(e.data);
    };

    let failLoop = null;
    let recorderError = null;
    const stopped = new Promise((resolve, reject) => {
      recorder.onstop = resolve;
      recorder.onerror = (e) => {
        const err = (e && e.error) || new Error('Video recording failed.');
        recorderError = err;
        if (failLoop) failLoop(err);
        reject(err);
      };
    });
    // Prevent premature unhandledrejection if `onerror` fires before `await stopped`.
    stopped.catch(() => {});

    paintFrame(0);
    await nextFrame();
    if (signal && signal.aborted) throw new CancelledError();
    if (recorderError) throw recorderError;

    recorder.start(250);
    const startedAt = performance.now();

    await new Promise((resolve, reject) => {
      let settled = false;
      const done = (fn, val) => {
        if (settled) return;
        settled = true;
        cancelAnimationFrame(raf);
        if (signal) signal.removeEventListener('abort', onAbort);
        failLoop = null;
        fn(val);
      };
      const onAbort = () => done(reject, new CancelledError());
      failLoop = (err) => done(reject, err);
      if (signal) {
        if (signal.aborted) return onAbort();
        signal.addEventListener('abort', onAbort, { once: true });
      }

      let renderedEnd = false;
      const tick = () => {
        if (settled) return;
        if (signal && signal.aborted) return done(reject, new CancelledError());
        if (recorderError) return done(reject, recorderError);
        const elapsed = (performance.now() - startedAt) / 1000;
        const frac = Math.min(1, elapsed / drawSeconds);
        // Avoid redundant GPU blits during the static hold phase after reaching 100%.
        if (frac < 1 || !renderedEnd) {
          paintFrame(frac * drawing.duration);
          if (onFrame) onFrame(outCanvas);
          if (frac >= 1) renderedEnd = true;
        }
        if (onProgress) onProgress(Math.min(1, elapsed / total), Math.min(elapsed, total), total);
        if (elapsed >= total) done(resolve);
        else raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
    });

    // Wait one frame interval so the final frame is flushed before stop().
    await nextFrame();
    if (recorder.state !== 'inactive') recorder.stop();
    await stopped;

    const mime = mimeType.split(';')[0];
    const blob = new Blob(chunks, { type: mime });
    if (blob.size === 0) {
      throw new Error('The browser produced an empty video file. Try switching to WebM or a smaller resolution.');
    }
    return { blob, ext: chosen.ext, label: chosen.label, mime, width, height, seconds: total };
  } catch (err) {
    if (recorder && recorder.state !== 'inactive') {
      recorder.onstop = null;
      recorder.onerror = null;
      try { recorder.stop(); } catch (e) { /* ignore */ }
    }
    throw err;
  } finally {
    cleanup();
  }
}
