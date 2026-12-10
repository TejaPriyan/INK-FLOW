/**
 * PNG export: re-renders the vector Drawing at 1x, 2x, or 3x scale.
 * Supports finished or current-frame capture, optional transparent background,
 * strict pixel-budget clamping, cooperative cancellation, and 0x0 canvas cleanup.
 */
import { Renderer } from '../engine/renderer.js';
import { CancelledError, nextTick } from '../core/job.js';

const MAX_PIXELS = 16_000_000;
const MAX_SIDE = 8192;

/** Largest size <= the requested one that strictly respects canvas memory limits. */
export function exportSize(drawing, scale) {
  let w = drawing.width * scale;
  let h = drawing.height * scale;
  const k = Math.min(1, Math.sqrt(MAX_PIXELS / Math.max(1, w * h)), MAX_SIDE / Math.max(1, w, h));
  w = Math.max(1, Math.floor(w * k));
  h = Math.max(1, Math.floor(h * k));
  return { width: w, height: h };
}

/**
 * @param {import('../engine/drawOps.js').Drawing} drawing
 * @param {{scale?: number, transparent?: boolean, time?: number|null, showPen?: boolean, signal?: AbortSignal}} [options]
 * @returns {Promise<{blob: Blob, width: number, height: number}>}
 */
export async function renderPNG(drawing, { scale = 1, transparent = false, time = null, showPen = false, signal } = {}) {
  if (signal && signal.aborted) throw new CancelledError();
  // Let the busy overlay paint before the synchronous render begins.
  await nextTick(signal);
  const { width, height } = exportSize(drawing, scale);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const renderer = new Renderer(canvas, { showPen, snapshots: false, transparent });
  try {
    renderer.setDrawing(drawing);
    const targetTime = time == null ? drawing.duration : Math.min(drawing.duration, Math.max(0, time));
    renderer.render(targetTime);
    if (signal && signal.aborted) throw new CancelledError();
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (signal && signal.aborted) throw new CancelledError();
    if (!blob) throw new Error('The browser could not encode the PNG (the image may be too large).');
    return { blob, width, height };
  } finally {
    renderer.destroy();
    canvas.width = 0;
    canvas.height = 0;
  }
}
