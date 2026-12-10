/**
 * Tiny pure-ASCII PDF 1.4 writer & String Art maker pack:
 *   - `buildNailPdf`: cover page with accurate circle/square diagram, colour swatches,
 *     estimated thread lengths, page numbers, A4 or US Letter paper, and empty-thread safety
 *   - `buildNailTemplatePdf`: 1:1 full-scale printable nail drilling template tiled across
 *     A4 or US Letter pages with alignment crosshairs and a 5 cm / 2 in scale bar
 */
import { estimateThreadMeters } from './nailList.js';

const FONTS = { F1: 'Helvetica', F2: 'Helvetica-Bold', F3: 'Courier' };
const KAPPA = 0.5522847498;
const PT_PER_CM = 72 / 2.54;

export const PAPER_SIZES = {
  a4: { label: 'A4 (210 × 297 mm)', width: 595.28, height: 841.89 },
  letter: { label: 'US Letter (8.5 × 11 in)', width: 612, height: 792 },
};

/** Escape a string for a PDF literal string and drop anything outside printable ASCII. */
function pdfString(text) {
  return String(text)
    .replace(/[^\x20-\x7e]/g, '?')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

const num = (v) => (Math.round(v * 100) / 100).toString();
const rgb = (c) => c.map((v) => num(v)).join(' ');

function hexToUnitRgb(hex) {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || '');
  return m ? [parseInt(m[1], 16) / 255, parseInt(m[2], 16) / 255, parseInt(m[3], 16) / 255] : [0.1, 0.11, 0.16];
}

class Page {
  constructor(width, height) {
    this.width = width;
    this.height = height;
    this.parts = [];
  }

  text(x, y, str, { font = 'F1', size = 10, color = [0, 0, 0] } = {}) {
    this.parts.push(`BT /${font} ${num(size)} Tf ${rgb(color)} rg 1 0 0 1 ${num(x)} ${num(this.height - y)} Tm (${pdfString(str)}) Tj ET`);
  }

  static digitsWidth(str, size, font = 'F1') {
    return String(str).length * size * (font === 'F3' ? 0.6 : 0.556);
  }

  line(x1, y1, x2, y2, { width = 0.5, color = [0, 0, 0] } = {}) {
    this.parts.push(`${num(width)} w ${rgb(color)} RG ${num(x1)} ${num(this.height - y1)} m ${num(x2)} ${num(this.height - y2)} l S`);
  }

  circle(cx, cy, r, { stroke = null, fill = null, width = 0.5 } = {}) {
    if (!stroke && !fill) return;
    const y = this.height - cy;
    const k = r * KAPPA;
    const path =
      `${num(cx + r)} ${num(y)} m ` +
      `${num(cx + r)} ${num(y + k)} ${num(cx + k)} ${num(y + r)} ${num(cx)} ${num(y + r)} c ` +
      `${num(cx - k)} ${num(y + r)} ${num(cx - r)} ${num(y + k)} ${num(cx - r)} ${num(y)} c ` +
      `${num(cx - r)} ${num(y - k)} ${num(cx - k)} ${num(y - r)} ${num(cx)} ${num(y - r)} c ` +
      `${num(cx + k)} ${num(y - r)} ${num(cx + r)} ${num(y - k)} ${num(cx + r)} ${num(y)} c h`;
    this.paint(path, stroke, fill, width);
  }

  rect(x, y, w, h, { stroke = null, fill = null, width = 0.5 } = {}) {
    if (!stroke && !fill) return;
    this.paint(`${num(x)} ${num(this.height - y - h)} ${num(w)} ${num(h)} re`, stroke, fill, width);
  }

  paint(path, stroke, fill, width) {
    if (!stroke && !fill) return;
    const op = stroke && fill ? 'B' : fill ? 'f' : 'S';
    const colors = `${fill ? `${rgb(fill)} rg ` : ''}${stroke ? `${rgb(stroke)} RG ` : ''}${num(width)} w `;
    this.parts.push(`${colors}${path} ${op}`);
  }
}

export class PdfDocument {
  constructor({ title = 'InkFlow' } = {}) {
    this.title = title;
    this.pages = [];
  }

  addPage(width = 595.28, height = 841.89) {
    const page = new Page(width, height);
    this.pages.push(page);
    return page;
  }

  build() {
    const objects = [];
    const add = (body) => objects.push(body) && objects.length;
    const catalog = add(null);
    const pagesRoot = add(null);
    const fontIds = {};
    for (const [key, base] of Object.entries(FONTS)) {
      fontIds[key] = add(`<< /Type /Font /Subtype /Type1 /BaseFont /${base} /Encoding /WinAnsiEncoding >>`);
    }
    const info = add(`<< /Title (${pdfString(this.title)}) /Producer (InkFlow) >>`);
    const fontRefs = Object.entries(fontIds).map(([k, id]) => `/${k} ${id} 0 R`).join(' ');

    const kids = [];
    for (const page of this.pages) {
      const stream = page.parts.join('\n');
      const content = add(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
      kids.push(
        add(`<< /Type /Page /Parent ${pagesRoot} 0 R /MediaBox [0 0 ${num(page.width)} ${num(page.height)}] /Resources << /Font << ${fontRefs} >> >> /Contents ${content} 0 R >>`)
      );
    }
    objects[catalog - 1] = `<< /Type /Catalog /Pages ${pagesRoot} 0 R >>`;
    objects[pagesRoot - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;

    let out = '%PDF-1.4\n';
    const offsets = [];
    objects.forEach((body, i) => {
      offsets.push(out.length);
      out += `${i + 1} 0 obj\n${body}\nendobj\n`;
    });
    const xref = out.length;
    out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
    for (const o of offsets) out += `${String(o).padStart(10, '0')} 00000 n \n`;
    out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return out;
  }

  toBlob() {
    return new Blob([this.build()], { type: 'application/pdf' });
  }
}

// ------------------------------------------------------------ nail list layout

const INK = [0.1, 0.11, 0.16];
const MUTED = [0.4, 0.42, 0.5];
const ACCENT = [0.6, 0.36, 0];

/** Compute actual nail bounding box so diagram scale never depends on hardcoded margins. */
function nailBounds(positions) {
  const { xs, ys } = positions;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (let i = 0; i < xs.length; i++) {
    if (xs[i] < minX) minX = xs[i];
    if (xs[i] > maxX) maxX = xs[i];
    if (ys[i] < minY) minY = ys[i];
    if (ys[i] > maxY) maxY = ys[i];
  }
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const span = Math.max(1, maxX - minX, maxY - minY);
  return { cx, cy, span };
}

function drawDiagram(page, meta, cx, cy, radius) {
  const n = meta.nails;
  const { xs, ys } = meta.positions;
  const bounds = nailBounds(meta.positions);
  const k = (radius * 2) / bounds.span;
  const at = (i) => [cx + (xs[i] - bounds.cx) * k, cy + (ys[i] - bounds.cy) * k];

  if (meta.shape === 'circle') page.circle(cx, cy, radius, { stroke: [0.8, 0.8, 0.82], width: 0.4 });
  else page.rect(cx - radius, cy - radius, radius * 2, radius * 2, { stroke: [0.8, 0.8, 0.82], width: 0.4 });

  const spacing = (meta.shape === 'circle' ? Math.PI * 2 * radius : 8 * radius) / Math.max(1, n);
  const every = Math.max(1, Math.ceil(15 / spacing));
  for (let i = 0; i < n; i++) {
    const [x, y] = at(i);
    page.circle(x, y, i === 0 ? 2.6 : 1.2, { fill: i === 0 ? ACCENT : INK });
    if (i % every !== 0 || (i !== 0 && n - i < every)) continue;
    const dx = x - cx;
    const dy = y - cy;
    const len = Math.hypot(dx, dy) || 1;
    const label = String(i);
    const w = Page.digitsWidth(label, 6.5);
    page.text(x + (dx / len) * 11 - w / 2, y + (dy / len) * 11 + 2.3, label, { size: 6.5, font: i === 0 ? 'F2' : 'F1', color: i === 0 ? ACCENT : MUTED });
  }
  const originLabel = meta.shape === 'square' ? 'at the top-left corner' : 'at the top';
  page.text(cx - 78, cy - 4, 'Nails are numbered clockwise', { size: 8.5, color: MUTED });
  page.text(cx - 78, cy + 8, `from nail 0 (orange, ${originLabel}).`, { size: 8.5, color: MUTED });
}

function addFooters(doc) {
  const total = doc.pages.length;
  doc.pages.forEach((p, idx) => {
    const label = `Page ${idx + 1} of ${total}`;
    p.text(p.width - 50 - Page.digitsWidth(label, 8), p.height - 26, label, { size: 8, color: MUTED });
    p.text(50, p.height - 26, 'InkFlow', { size: 8, color: MUTED });
  });
}

/**
 * Build printable instructions (A4 or US Letter): cover page with nail diagram, colour
 * swatches, and estimated thread length, followed by each active thread's sequence pages.
 * @param {object} meta drawing.meta.string
 * @param {{paper?: 'a4'|'letter', boardCm?: number, imageName?: string}} [options]
 */
export function buildNailPdf(meta, { paper = 'a4', boardCm = 40, imageName = '' } = {}) {
  const sz = PAPER_SIZES[paper] || PAPER_SIZES.a4;
  const doc = new PdfDocument({ title: imageName ? `InkFlow string art: ${imageName}` : 'InkFlow string art instructions' });
  const total = meta.threads.reduce((s, t) => s + Math.max(0, t.sequence.length - 1), 0);
  const est = estimateThreadMeters(meta, boardCm);

  const cover = doc.addPage(sz.width, sz.height);
  cover.text(50, 62, 'String art instructions', { font: 'F2', size: 22, color: INK });
  const subtitle = `${meta.nails} nails on a ${meta.shape}, ${total.toLocaleString('en-US')} lines` +
    (est.totalMeters > 0 ? ` (~${Math.ceil(est.totalMeters)} m / ${Math.ceil(est.totalMeters * 3.281)} ft for a ${boardCm} cm frame)` : '');
  cover.text(50, 82, subtitle, { size: 10, color: MUTED });
  if (imageName) cover.text(50, 96, `Image: ${imageName}`, { size: 9, color: MUTED });

  const diagramRadius = Math.min(175, (sz.height - 390) * 0.44);
  const diagramCy = 115 + diagramRadius + 24;
  drawDiagram(cover, meta, sz.width / 2, diagramCy, diagramRadius);

  let y = diagramCy + diagramRadius + 38;
  cover.text(50, y, 'How to use this list', { font: 'F2', size: 11.5, color: INK });
  const tips = [
    '1. Hammer the nails in evenly and number them as shown above.',
    '2. Tie the thread to the first nail of its list.',
    '3. Wrap the thread around the next nail, then the next, following the list in order.',
    meta.threads.length > 1
      ? '4. Wind each colour separately, in the order the lists are printed.'
      : '4. Keep the thread taut and finish by tying it off at the last nail.',
  ];
  for (const t of tips) {
    y += 15;
    cover.text(50, y, t, { size: 9.5, color: MUTED });
  }
  meta.threads.forEach((thread, i) => {
    const lineY = y + 24 + i * 15;
    const count = Math.max(0, thread.sequence.length - 1);
    cover.rect(50, lineY - 7.5, 8, 8, { fill: hexToUnitRgb(thread.color), stroke: [0.6, 0.6, 0.65], width: 0.4 });
    const summary = count === 0
      ? `${thread.name} thread: 0 lines (not used)`
      : `${thread.name} thread: start at nail ${thread.sequence[0]}, ${count.toLocaleString('en-US')} lines (~${Math.ceil(est.perThread[i])} m)`;
    cover.text(64, lineY, summary, { font: 'F2', size: 9.5, color: INK });
  });

  const PER_ROW = 12;
  const ROW_HEIGHT = 11;
  const maxRows = Math.max(20, Math.floor((sz.height - 152) / ROW_HEIGHT));

  for (let ti = 0; ti < meta.threads.length; ti++) {
    const thread = meta.threads[ti];
    const seq = thread.sequence || [];
    if (seq.length < 2) continue; // skip empty threads instead of emitting blank pages
    let page = doc.addPage(sz.width, sz.height);
    let row = 0;
    const lines = seq.length - 1;
    const header = (p) => {
      p.rect(50, 44, 11, 11, { fill: hexToUnitRgb(thread.color), stroke: [0.6, 0.6, 0.65], width: 0.5 });
      p.text(67, 54, `${thread.name} thread`, { font: 'F2', size: 15, color: INK });
      p.text(50, 70, `${lines.toLocaleString('en-US')} lines (~${Math.ceil(est.perThread[ti])} m). Read left to right: wind around each nail in turn.`, { size: 9, color: MUTED });
      p.text(50, 92, 'Pos    Nail order', { font: 'F3', size: 8, color: MUTED });
    };
    header(page);
    for (let start = 0; start < seq.length; start += PER_ROW) {
      if (row >= maxRows) {
        page = doc.addPage(sz.width, sz.height);
        row = 0;
        header(page);
      }
      const chunk = seq.slice(start, start + PER_ROW).map((v) => String(v).padStart(3, ' '));
      const more = start + PER_ROW < seq.length;
      const label = String(start).padStart(5, ' ');
      const text = `${label}  ${start === 0 ? 'Nail' : '    '} ${chunk.join(' -> ')}${more ? ' ->' : ''}`;
      page.text(50, 106 + row * ROW_HEIGHT, text, { font: 'F3', size: 8, color: INK });
      row++;
    }
  }
  addFooters(doc);
  return doc;
}

/**
 * Build a 1:1 full-scale printable nail drilling template tiled across A4 or US Letter sheets.
 * Print at "100% / Actual size", align the corner crosshairs, tape together, and tap nails
 * directly through the numbered drill marks.
 */
export function buildNailTemplatePdf(meta, { boardCm = 30, paper = 'a4' } = {}) {
  const sz = PAPER_SIZES[paper] || PAPER_SIZES.a4;
  const doc = new PdfDocument({ title: `InkFlow 1:1 nail template (${boardCm} cm ${meta.shape})` });
  const margin = 36; // 0.5 in printable margin
  const usableW = sz.width - margin * 2;
  const usableH = sz.height - margin * 2;

  const boardPt = boardCm * PT_PER_CM;
  const padPt = 28; // room around nails for numbers
  const totalW = boardPt + padPt * 2;
  const totalH = boardPt + padPt * 2;
  const cols = Math.max(1, Math.ceil(totalW / usableW));
  const rows = Math.max(1, Math.ceil(totalH / usableH));

  const { xs, ys } = meta.positions;
  const bounds = nailBounds(meta.positions);
  const k = boardPt / bounds.span;
  const gridW = cols * usableW;
  const gridH = rows * usableH;
  const originX = gridW / 2;
  const originY = gridH / 2;

  const nailPts = [];
  for (let i = 0; i < meta.nails; i++) {
    nailPts.push([
      originX + (xs[i] - bounds.cx) * k,
      originY + (ys[i] - bounds.cy) * k,
    ]);
  }

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const page = doc.addPage(sz.width, sz.height);
      const tileX = c * usableW;
      const tileY = r * usableH;

      // Dashed-style border & corner alignment crosshairs
      page.rect(margin, margin, usableW, usableH, { stroke: [0.82, 0.84, 0.88], width: 0.4 });
      for (const [cx, cy] of [[margin, margin], [margin + usableW, margin], [margin, margin + usableH], [margin + usableW, margin + usableH]]) {
        page.line(cx - 8, cy, cx + 8, cy, { width: 0.6, color: ACCENT });
        page.line(cx, cy - 8, cx, cy + 8, { width: 0.6, color: ACCENT });
      }
      page.text(margin + 6, margin + 14, `1:1 Nail Template - ${boardCm} cm ${meta.shape} (${meta.nails} nails) | Tile Row ${r + 1}/${rows}, Col ${c + 1}/${cols}`, { size: 8, font: 'F2', color: INK });
      page.text(margin + 6, margin + 25, 'Print at 100% (Actual size). Match corner orange crosshairs.', { size: 7.5, color: MUTED });

      // On Tile (1, 1), draw a 5 cm calibration scale bar so makers can verify 100% print scale.
      if (r === 0 && c === 0) {
        const barLen = 5 * PT_PER_CM;
        const bx = margin + 8;
        const by = margin + 40;
        page.line(bx, by, bx + barLen, by, { width: 1.2, color: INK });
        for (let cm = 0; cm <= 5; cm++) {
          const tx = bx + cm * PT_PER_CM;
          page.line(tx, by - 4, tx, by + 4, { width: 0.7, color: INK });
        }
        page.text(bx, by + 13, 'Scale check: 5.0 cm (measure with a ruler before drilling)', { size: 7.5, color: MUTED });
      }

      // Draw frame guide and nails falling inside this tile
      const cxLocal = margin + (originX - tileX);
      const cyLocal = margin + (originY - tileY);
      const rad = boardPt / 2;
      if (cxLocal >= margin - 4 && cxLocal <= margin + usableW + 4 && cyLocal >= margin - 4 && cyLocal <= margin + usableH + 4) {
        page.line(cxLocal - 10, cyLocal, cxLocal + 10, cyLocal, { width: 0.5, color: MUTED });
        page.line(cxLocal, cyLocal - 10, cxLocal, cyLocal + 10, { width: 0.5, color: MUTED });
        page.text(cxLocal + 6, cyLocal - 4, 'Center', { size: 7.5, color: MUTED });
      }

      const inTile = (px, py) => px >= margin - 2 && px <= margin + usableW + 2 && py >= margin - 2 && py <= margin + usableH + 2;
      for (let i = 0; i < meta.nails; i++) {
        const px = margin + (nailPts[i][0] - tileX);
        const py = margin + (nailPts[i][1] - tileY);
        if (!inTile(px, py)) continue;
        // Drill crosshair + pin dot
        page.circle(px, py, i === 0 ? 3.2 : 1.8, { stroke: i === 0 ? ACCENT : INK, fill: i === 0 ? ACCENT : null, width: 0.6 });
        page.line(px - 3.5, py, px + 3.5, py, { width: 0.35, color: MUTED });
        page.line(px, py - 3.5, px, py + 3.5, { width: 0.35, color: MUTED });
        if (i % 5 === 0) {
          const dx = nailPts[i][0] - originX;
          const dy = nailPts[i][1] - originY;
          const len = Math.hypot(dx, dy) || 1;
          const lx = px + (dx / len) * 12;
          const ly = py + (dy / len) * 12;
          if (inTile(lx, ly)) {
            const lbl = String(i);
            page.text(lx - Page.digitsWidth(lbl, 6.5) / 2, ly + 2.2, lbl, { size: 6.5, font: i === 0 ? 'F2' : 'F1', color: i === 0 ? ACCENT : INK });
          }
        }
      }
      // Subtle frame line segments between neighbouring nails inside this tile
      for (let i = 0; i < meta.nails; i++) {
        const j = (i + 1) % meta.nails;
        const x1 = margin + (nailPts[i][0] - tileX);
        const y1 = margin + (nailPts[i][1] - tileY);
        const x2 = margin + (nailPts[j][0] - tileX);
        const y2 = margin + (nailPts[j][1] - tileY);
        if (inTile(x1, y1) && inTile(x2, y2)) {
          page.line(x1, y1, x2, y2, { width: 0.35, color: [0.75, 0.78, 0.82] });
        }
      }
      void rad;
    }
  }
  addFooters(doc);
  return doc;
}
