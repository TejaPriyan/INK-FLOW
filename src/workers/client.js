/**
 * Hardened promise wrapper around a Web Worker job.
 *
 * Fixes:
 *   - Guards synchronous `postMessage` throws (never leaks worker or abort listener)
 *   - Handles `onmessageerror` (prevents infinite hangs on deserialisation failure)
 *   - Distinguishes startup/load failures (before first worker message -> WorkerUnavailableError)
 *     from post-startup runtime crashes (never re-runs broken jobs on the main thread)
 *   - Clears handlers and guards post-settle messages
 */
import { CancelledError } from '../core/job.js';

/** Thrown when workers cannot be created or loaded (old browsers, restricted contexts). */
export class WorkerUnavailableError extends Error {
  constructor(message = 'Web Workers are not available') {
    super(message);
    this.name = 'WorkerUnavailableError';
  }
}

/**
 * @param {() => Worker} createWorker factory
 * @param {object} message posted to the worker to start the job
 * @param {{transfer?: Transferable[], signal?: AbortSignal, onProgress?: (fraction: number, label?: string) => void}} [options]
 * @returns {Promise<object>} the `done` message
 */
export function runWorker(createWorker, message, { transfer = [], signal, onProgress } = {}) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) {
      reject(new CancelledError());
      return;
    }
    let worker;
    try {
      worker = createWorker();
    } catch (err) {
      reject(new WorkerUnavailableError(err && err.message));
      return;
    }
    let settled = false;
    let started = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      if (signal) signal.removeEventListener('abort', onAbort);
      worker.onmessage = null;
      worker.onerror = null;
      worker.onmessageerror = null;
      try { worker.terminate(); } catch (err) { /* ignore */ }
      fn(value);
    };
    const onAbort = () => finish(reject, new CancelledError());
    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    worker.onmessage = (event) => {
      if (settled) return;
      started = true;
      const data = (event && event.data) || {};
      if (data.type === 'progress') {
        if (onProgress) onProgress(data.fraction, data.label);
      } else if (data.type === 'done') {
        finish(resolve, data);
      } else if (data.type === 'error') {
        finish(reject, new Error(data.message || 'The background worker failed.'));
      }
    };
    worker.onmessageerror = () => {
      finish(reject, new Error('Could not read the result from the background worker.'));
    };
    worker.onerror = (event) => {
      if (event && event.preventDefault) event.preventDefault();
      const msg = (event && event.message) || 'The background worker could not start.';
      // Load/startup failures before any message arrive as WorkerUnavailableError so callers
      // fall back cleanly; runtime crashes after the worker has started stay real errors.
      const err = started ? new Error(msg) : new WorkerUnavailableError(msg);
      finish(reject, err);
    };
    try {
      worker.postMessage(message, transfer);
    } catch (err) {
      finish(reject, err);
    }
  });
}
