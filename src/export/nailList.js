/**
 * Printable nail-order lists and thread-length calculators for String Art, built from
 * `drawing.meta.string`.
 */

/** Escape a single RFC 4180 CSV field. */
function csvCell(v) {
  const s = String(v == null ? '' : v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** "Nail 0 -> 147 -> 32 -> ..." for one thread (or "(none)" when empty). */
export function sequenceText(sequence) {
  if (!sequence || sequence.length === 0) return '(none)';
  return `Nail ${sequence.join(' -> ')}`;
}

/**
 * Estimate physical thread length (in metres) required for a given frame diameter/side (cm).
 * Adds ~4 mm per nail wrap for realistic DIY material planning.
 * @returns {{totalMeters: number, perThread: number[]}}
 */
export function estimateThreadMeters(meta, boardCm = 40) {
  const { xs, ys } = meta.positions || {};
  if (!xs || !ys || xs.length === 0) return { totalMeters: 0, perThread: meta.threads.map(() => 0) };
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (let i = 0; i < xs.length; i++) {
    if (xs[i] < minX) minX = xs[i];
    if (xs[i] > maxX) maxX = xs[i];
    if (ys[i] < minY) minY = ys[i];
    if (ys[i] > maxY) maxY = ys[i];
  }
  const span = Math.max(1, maxX - minX, maxY - minY);
  const cmPerUnit = boardCm / span;
  const wrapCm = 0.4; // ~4 mm around each nail pin

  let totalCm = 0;
  const perThread = meta.threads.map((thread) => {
    const seq = thread.sequence || [];
    let cm = 0;
    for (let i = 1; i < seq.length; i++) {
      const a = seq[i - 1];
      const b = seq[i];
      cm += Math.hypot(xs[b] - xs[a], ys[b] - ys[a]) * cmPerUnit + wrapCm;
    }
    totalCm += cm;
    return cm / 100;
  });
  return { totalMeters: totalCm / 100, perThread };
}

/**
 * CSV with one row per line of thread:
 *   thread,step,from_nail,to_nail
 */
export function buildNailCsv(meta) {
  const rows = ['thread,step,from_nail,to_nail'];
  for (const thread of meta.threads) {
    const name = csvCell(thread.name);
    for (let i = 1; i < thread.sequence.length; i++) {
      rows.push(`${name},${i},${thread.sequence[i - 1]},${thread.sequence[i]}`);
    }
  }
  return `${rows.join('\r\n')}\r\n`;
}

/** Plain-text version: one "Nail a -> b -> c" line per thread, with header and thread estimate. */
export function buildNailText(meta, { boardCm = 40 } = {}) {
  const est = estimateThreadMeters(meta, boardCm);
  const origin = meta.shape === 'square' ? 'top-left corner' : 'top';
  const out = [
    `InkFlow string art: ${meta.nails} nails on a ${meta.shape}, ${meta.lines} lines`,
    `Nails are numbered clockwise from the ${origin}.`,
    `Estimated thread for a ${boardCm} cm frame: ~${Math.ceil(est.totalMeters)} m (${Math.ceil(est.totalMeters * 3.281)} ft).`,
    '',
  ];
  meta.threads.forEach((thread, idx) => {
    const lines = Math.max(0, thread.sequence.length - 1);
    if (lines === 0) {
      out.push(`${thread.name} thread (0 lines — not used)`, '');
    } else {
      out.push(
        `${thread.name} thread (${lines} lines) — ~${Math.ceil(est.perThread[idx])} m`,
        sequenceText(thread.sequence),
        ''
      );
    }
  });
  return out.join('\n');
}
