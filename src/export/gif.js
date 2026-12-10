/**
 * Animated GIF export (Upgraded):
 *   - Single-pass frame rendering + off-thread Web Worker encoding (`gif.worker.js`)
 *   - Fixes `loop: false` spec bug (omits NETSCAPE2.0 block -> plays once, not twice)
 *   - Fixes off-by-one duration inflation (+1/fps)
 *   - Fixes column-4 aliasing via prime-stride pixel sampling
 *   - Gives finished frame fair weight so Whiteboard's final colour reveal never washes out
 *   - Optional temporally-stable Bayer 4x4 dithering for Painter & Whiteboard gradients
 *   - Pixel-budget cap protects tall vertical images from 2+ MP GIF frames
 */
import { Renderer } from '../engine/renderer.js';
import { CancelledError, nextTick } from '../core/job.js';
import { medianCut, makeQuantizer, GifEncoder } from '../core/gif.js';
import { runWorker, WorkerUnavailableError } from '../workers/client.js';

const MAX_GIF_PIXELS = 800_000; // protects tall strips while keeping 600x1200 intact
const createGifWorker = () => new Worker(new URL('../workers/gif.worker.js', import.meta.url), { type: 'module' });

/** Output size for a drawing at a given width (respects aspect ratio & pixel budget). */
export function gifSize(drawing, width) {
  let w = Math.min(width, Math.round(drawing.width * 2));
  let h = Math.max(1, Math.round((w * drawing.height) / drawing.width));
  if (w * h > MAX_GIF_PIXELS) {
    const k = Math.sqrt(MAX_GIF_PIXELS / (w * h));
    w = Math.max(1, Math.floor(w * k));
    h = Math.max(1, Math.floor(h * k));
  }
  return { width: w, height: h };
}

/** Number of frames a given length and frame rate produce (the held last frame is extra time, not a frame). */
export function gifFrameCount(seconds, fps, hold = 1.2) {
  return Math.max(2, Math.round(Math.max(1, seconds - hold) * fps) + 1);
}

/**
 * Sample every ~5th pixel using a prime stride (17 px) + staggered offset so columns
 * on multiples-of-4 widths (320/480/640) never alias against thin vertical lines.
 */
function sampleFrame(rgba, offsetPx = 0) {
  const totalPx = rgba.length >> 2;
  const stride = 7; // prime -> visits every column modulo 2, 4, 8 evenly
  const count = Math.ceil((totalPx - (offsetPx % stride)) / stride);
  const sub = new Uint8ClampedArray(Math.max(0, count) * 4);
  let j = 0;
  for (let p = offsetPx % stride; p < totalPx; p += stride) {
    const i = p * 4;
    sub[j] = rgba[i];
    sub[j + 1] = rgba[i + 1];
    sub[j + 2] = rgba[i + 2];
    sub[j + 3] = 255;
    j += 4;
  }
  return sub;
}

/**
 * @param {import('../engine/drawOps.js').Drawing} drawing
 * @param {{width?: number, fps?: number, seconds?: number, hold?: number, loop?: boolean,
 *          showPen?: boolean, dither?: number, signal?: AbortSignal,
 *          onProgress?: (fraction: number, label: string) => void,
 *          onFrame?: (canvas: HTMLCanvasElement) => void}} [options]
 * @returns {Promise<{blob: Blob, width: number, height: number, frames: number, seconds: number}>}
 */
export async function renderGif(drawing, options = {}) {
  const {
    width: wanted = 480,
    fps = 12,
    seconds = 6,
    hold = 1.2,
    loop = true,
    showPen = true,
    dither: wantedDither = null,
    signal,
    onProgress,
    onFrame,
  } = options;
  if (signal && signal.aborted) throw new CancelledError();

  const { width, height } = gifSize(drawing, wanted);
  const frames = gifFrameCount(seconds, fps, hold);
  const mode = drawing.meta && drawing.meta.mode;
  const dither = wantedDither != null ? wantedDither : (mode === 'painter' || mode === 'whiteboard' ? 0.65 : 0);

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const renderer = new Renderer(canvas, { showPen, snapshots: false });
  renderer.setDrawing(drawing);
  const reader = document.createElement('canvas');
  reader.width = width;
  reader.height = height;
  const readCtx = reader.getContext('2d', { willReadFrequently: true });
  if (!readCtx) {
    renderer.destroy();
    throw new Error('Could not allocate a 2D canvas for GIF capture.');
  }

  const check = () => {
    if (signal && signal.aborted) throw new CancelledError();
  };

  try {
    // 1. Single-pass render: capture every frame once (eliminates the duplicate full render!).
    const frameBuffers = new Array(frames);
    const delays = new Int32Array(frames);
    const drawSeconds = Math.max(0.5, seconds - hold);
    const startCs = (k) => Math.round((100 * drawSeconds * k) / (frames - 1));
    let totalCs = 0;

    // Pick ~9 representative frames across the timeline + extra weight on the final frame
    // so Whiteboard's end-only colour photo reveal gets rich palette entries.
    const sampleIndices = new Set([frames - 1]);
    for (const f of [0.08, 0.2, 0.35, 0.5, 0.65, 0.8, 0.92, 0.97]) {
      sampleIndices.add(Math.min(frames - 1, Math.round(f * (frames - 1))));
    }
    const samples = [];

    for (let k = 0; k < frames; k++) {
      check();
      renderer.render((k / (frames - 1)) * drawing.duration);
      if (onFrame) onFrame(canvas);
      readCtx.drawImage(canvas, 0, 0);
      const rgba = new Uint8ClampedArray(readCtx.getImageData(0, 0, width, height).data);
      frameBuffers[k] = rgba;

      if (sampleIndices.has(k)) {
        const sub = sampleFrame(rgba, k);
        samples.push(sub);
        // Weight the completed final image 3x for Whiteboard/Painter so final colours stay vivid.
        if (k === frames - 1 && (mode === 'whiteboard' || mode === 'painter')) {
          samples.push(sampleFrame(rgba, 2), sampleFrame(rgba, 5));
        }
      }

      // Exact duration: frames 0..frames-2 cover drawSeconds; final frame holds `hold` seconds.
      const delay = k === frames - 1 ? Math.max(2, Math.round(hold * 100)) : Math.max(2, startCs(k + 1) - startCs(k));
      delays[k] = delay;
      totalCs += delay;

      if (onProgress) onProgress(0.45 * ((k + 1) / frames), `Rendering frame ${k + 1} of ${frames}`);
      if ((k & 1) === 1) await nextTick(signal);
    }

    // 2. Encode off the main thread in `gif.worker.js` (with main-thread fallback).
    let bytes;
    let encodedFrames = frames;
    if (typeof Worker === 'function') {
      try {
        const transfer = [
          ...frameBuffers.map((b) => b.buffer),
          ...samples.map((s) => s.buffer),
          delays.buffer,
        ];
        const done = await runWorker(
          createGifWorker,
          { width, height, frames: frameBuffers, delays, samples, loop, dither },
          {
            transfer,
            signal,
            onProgress: (f, label) => onProgress && onProgress(0.45 + 0.55 * f, label),
          }
        );
        bytes = done.bytes;
        encodedFrames = done.encodedFrames || frames;
      } catch (err) {
        if (!(err instanceof WorkerUnavailableError)) throw err;
      }
    }

    if (!bytes) {
      check();
      if (onProgress) onProgress(0.5, 'Building colour palette');
      const palette = medianCut(samples, 255);
      const quantizer = makeQuantizer(palette);
      const encoder = new GifEncoder({ width, height, palette, loop: loop ? 0 : null });
      const qOpts = dither > 0 ? { width, height, dither } : null;
      for (let k = 0; k < frames; k++) {
        check();
        encoder.addFrame(quantizer.quantize(frameBuffers[k], width * height, qOpts), delays[k]);
        if (onProgress) onProgress(0.5 + 0.5 * ((k + 1) / frames), `Encoding frame ${k + 1} of ${frames}`);
        if ((k & 1) === 1) await nextTick(signal);
      }
      bytes = encoder.finish();
      encodedFrames = encoder.encodedFrames || frames;
    }

    return {
      blob: new Blob([bytes], { type: 'image/gif' }),
      width,
      height,
      frames: encodedFrames,
      seconds: totalCs / 100,
    };
  } finally {
    renderer.destroy();
    canvas.width = 0;
    canvas.height = 0;
    reader.width = 0;
    reader.height = 0;
  }
}
