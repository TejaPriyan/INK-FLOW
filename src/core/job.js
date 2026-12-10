/**
 * Cooperative job helpers: cancellation, progress reporting and yielding to the UI.
 *
 * Long pipelines (edge detection, tracing, ...) are split into stages and call
 * `await stage(ctx, fraction, label)` between them. That single call
 *   1. throws CancelledError if the user pressed Cancel,
 *   2. reports progress to the overlay,
 *   3. hands control back to the browser so the page stays responsive (skipped inside
 *      Web Workers when `ctx.yieldToUI === false`).
 */

export class CancelledError extends Error {
  constructor(message = 'Cancelled') {
    super(message);
    this.name = 'CancelledError';
  }
}

/** Throw CancelledError when the signal has been aborted. */
export function throwIfAborted(signal) {
  if (signal && signal.aborted) throw new CancelledError();
}

/**
 * Let the browser paint and process input before continuing.
 * If an AbortSignal is supplied, aborts wake immediately rather than waiting out a
 * background-tab timer throttle.
 */
export function nextTick(signal) {
  if (signal && signal.aborted) return Promise.reject(new CancelledError());
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new CancelledError());
    };
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, 0);
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Pipeline checkpoint: check for cancellation, report progress, yield to the UI.
 * @param {{signal?: AbortSignal, onProgress?: (fraction: number, label?: string) => void, yieldToUI?: boolean}} ctx
 * @param {number} fraction progress in 0..1 at the START of the upcoming step
 * @param {string} [label] human readable description of the upcoming step
 */
export async function stage(ctx, fraction, label) {
  const signal = ctx && ctx.signal;
  throwIfAborted(signal);
  if (ctx && ctx.onProgress) ctx.onProgress(fraction, label);
  if (ctx && ctx.yieldToUI === false) return;
  await nextTick(signal);
  throwIfAborted(signal);
}
