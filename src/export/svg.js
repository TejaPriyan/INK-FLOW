/**
 * SVG vector export for Sketch Replay, One-Line, String Art, and Painter.
 *
 * Upgrades:
 *   - Supports all stroke-based modes including String Art (with nail dots & blend modes) and Painter
 *   - Plotter / Laser-ready mode (`plotter: true`): inline presentation attributes on every <path>
 *     (compatible with AxiDraw/vpype, Cricut, LightBurn, Figma, Illustrator)
 *   - Transparent background option (`transparent: true`)
 *   - Fast O(ops) `countPaths(drawing)` with zero array cloning for the Export menu
 *   - Sanitises colours & XML 1.0 control chars; fixes `alpha: null`, per-style caps/joins,
 *     and `prefers-reduced-motion` `stroke-dasharray: none`
 */

const fmt = (v) => String(Math.round(v * 10) / 10);

/** Escape XML special characters and strip illegal XML 1.0 C0 control characters. */
const escapeXml = (s) =>
  String(s)
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '')
    .replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]));

/** Ensure colour values are safe CSS/SVG colours before emitting into <style> or attributes. */
function safeColor(color, fallback = '#000000') {
  const s = String(color || '').trim();
  if (/^#[0-9a-f]{3,8}$/i.test(s) || /^rgba?\(\s*[\d.,\s%]+\)$/i.test(s) || /^[a-z]+$/i.test(s)) return s;
  return fallback;
}

/** The opacity a style should have as a flat SVG stroke (grain passes are partly see-through). */
function strokeOpacity(style) {
  const alpha = style.alpha == null ? 1 : style.alpha;
  const grain = style.texture === 'grain' && typeof style.grain === 'number' ? style.grain : 1;
  return Math.round(alpha * grain * 100) / 100;
}

function cssBlendMode(composite) {
  if (composite === 'multiply') return 'multiply';
  if (composite === 'lighter') return 'screen';
  return null;
}

/** Fast O(ops) vector path count without copying coordinates (used by export menu descriptions). */
export function countPaths(drawing) {
  let count = 0;
  let lastStyle = -1;
  let lastX = NaN;
  let lastY = NaN;
  let lastT1 = NaN;
  for (const op of drawing.ops) {
    if (op.type !== 'stroke') continue;
    const style = drawing.styles[op.style];
    if (!style || strokeOpacity(style) <= 0 || op.pts.length < 4) continue;
    const fx = op.pts[0];
    const fy = op.pts[1];
    const joins =
      lastStyle === op.style &&
      Math.abs(lastX - fx) < 0.01 &&
      Math.abs(lastY - fy) < 0.01 &&
      Math.abs(lastT1 - op.t0) < 0.5;
    if (!joins) count++;
    lastStyle = op.style;
    lastX = op.pts[op.pts.length - 2];
    lastY = op.pts[op.pts.length - 1];
    lastT1 = op.t1;
  }
  return count;
}

/**
 * Visible stroke ops merged into paths.
 * @returns {Array<{style: number, points: number[], t0: number, t1: number}>}
 */
export function collectPaths(drawing) {
  const paths = [];
  let last = null;
  for (const op of drawing.ops) {
    if (op.type !== 'stroke') continue;
    const style = drawing.styles[op.style];
    if (!style || strokeOpacity(style) <= 0 || op.pts.length < 4) continue;
    const fx = op.pts[0];
    const fy = op.pts[1];
    const endX = last ? last.points[last.points.length - 2] : NaN;
    const endY = last ? last.points[last.points.length - 1] : NaN;
    const joins =
      last &&
      last.style === op.style &&
      Math.abs(endX - fx) < 0.01 &&
      Math.abs(endY - fy) < 0.01 &&
      Math.abs(last.t1 - op.t0) < 0.5;
    if (joins) {
      for (let i = 2; i < op.pts.length; i++) last.points.push(op.pts[i]);
      last.t1 = op.t1;
    } else {
      last = { style: op.style, points: Array.from(op.pts), t0: op.t0, t1: op.t1 };
      paths.push(last);
    }
  }
  return paths;
}

/** Build the SVG `d="..."` string using array join instead of O(n^2)-prone string concatenation. */
function pathData(points) {
  const segs = new Array(points.length >> 1);
  segs[0] = `M${fmt(points[0])} ${fmt(points[1])}`;
  for (let i = 2, k = 1; i < points.length; i += 2, k++) {
    segs[k] = `${fmt(points[i])} ${fmt(points[i + 1])}`;
  }
  return segs.join(' ');
}

/**
 * @param {import('../engine/drawOps.js').Drawing} drawing
 * @param {{animate?: boolean, plotter?: boolean, transparent?: boolean, title?: string}} [options]
 * @returns {string} the SVG document
 */
export function buildSvg(drawing, { animate = false, plotter = false, transparent = false, title = 'InkFlow drawing' } = {}) {
  const { width, height } = drawing;
  const paths = collectPaths(drawing);
  const out = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${fmt(width)} ${fmt(height)}" width="${fmt(width)}" height="${fmt(height)}" role="img">`);
  out.push(`<title>${escapeXml(title)}</title>`);

  const used = [...new Set(paths.map((p) => p.style))].sort((a, b) => a - b);

  if (!plotter) {
    const css = ['path{fill:none;stroke-linecap:round;stroke-linejoin:round}'];
    for (const id of used) {
      const s = drawing.styles[id];
      const opacity = strokeOpacity(s);
      const blend = cssBlendMode(s.composite);
      const parts = [
        `stroke:${safeColor(s.color)}`,
        `stroke-width:${Math.round(s.width * 100) / 100}`,
      ];
      if (opacity < 1) parts.push(`stroke-opacity:${opacity}`);
      if (s.cap && s.cap !== 'round') parts.push(`stroke-linecap:${escapeXml(s.cap)}`);
      if (s.join && s.join !== 'round') parts.push(`stroke-linejoin:${escapeXml(s.join)}`);
      if (blend) parts.push(`mix-blend-mode:${blend}`);
      css.push(`.s${id}{${parts.join(';')}}`);
    }
    if (animate) {
      css.push('path{stroke-dasharray:1 2;stroke-dashoffset:1.01;animation:draw var(--d) linear var(--t) both}');
      css.push('@keyframes draw{from{stroke-dashoffset:1.01}to{stroke-dashoffset:0}}');
      css.push('@media (prefers-reduced-motion:reduce){path{animation:none;stroke-dasharray:none;stroke-dashoffset:0}}');
    }
    out.push(`<style>${css.join('')}</style>`);
  }

  if (!transparent) {
    const bgColor = safeColor((drawing.background && drawing.background.color) || '#ffffff', '#ffffff');
    out.push(`<rect width="100%" height="100%" fill="${bgColor}"/>`);
  }

  // Optional String Art nail markers
  const nailsOp = drawing.ops.find((o) => o.type === 'nails');
  if (nailsOp && nailsOp.xs && nailsOp.xs.length > 0) {
    const nailColor = safeColor(nailsOp.color, '#8c8678');
    const r = fmt(nailsOp.radius || 3);
    out.push(`<g fill="${nailColor}">`);
    for (let i = 0; i < nailsOp.xs.length; i++) {
      out.push(`<circle cx="${fmt(nailsOp.xs[i])}" cy="${fmt(nailsOp.ys[i])}" r="${r}"/>`);
    }
    out.push('</g>');
  }

  for (const p of paths) {
    const d = pathData(p.points);
    if (plotter) {
      const s = drawing.styles[p.style];
      const opacity = strokeOpacity(s);
      const opAttr = opacity < 1 ? ` stroke-opacity="${opacity}"` : '';
      const cap = s.cap || 'round';
      const join = s.join || 'round';
      out.push(`<path fill="none" stroke="${safeColor(s.color)}" stroke-width="${Math.round(s.width * 100) / 100}" stroke-linecap="${escapeXml(cap)}" stroke-linejoin="${escapeXml(join)}"${opAttr} d="${d}"/>`);
    } else {
      const timing = animate ? ` pathLength="1" style="--d:${Math.max(1, Math.round(p.t1 - p.t0))}ms;--t:${Math.round(p.t0)}ms"` : '';
      out.push(`<path class="s${p.style}"${timing} d="${d}"/>`);
    }
  }
  out.push('</svg>');
  return out.join('\n');
}
