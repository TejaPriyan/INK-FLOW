/**
 * Renderer: turns a Drawing + a point in time into pixels, fast.
 *
 * Upgrades:
 *   - Separate (scaleX, scaleY) view transform (fixes 1-2px even-dimension video/reveal edges)
 *   - Stateful style tracking in `commitRange` (avoids 32,000+ redundant Canvas 2D state mutations)
 *   - Strict snapshot cap (`snaps.length < maxSnaps` and never snapshots `ops.length`)
 *   - Shared style objects between `layer` and `display` when no context-bound grain pattern is used
 *   - Optional `transparent: true` background mode (for transparent PNG exports)
 *   - Same-timestamp render skip + `cursor.hideAfter` clean Whiteboard exit
 *   - Proper 0x0 backing-store release on snapshot eviction & `destroy()`
 */
import { penState } from './drawOps.js';
import { paintBackground, createGrainPattern, paintOverlay } from './textures.js';

const MAX_BATCH_POINTS = 20000;
const SNAP_MIN_OPS = 1500;
const SNAP_MAX = 10;
const SNAP_BUDGET_BYTES = 96e6;
const SNAP_SKIP_MIN = 256;

// ---------------------------------------------------------------- op drawers

export const opDrawers = {
  stroke: drawStroke,
};

export function registerOpType(type, drawer) {
  opDrawers[type] = drawer;
}

export const cursorDrawers = {
  dot: drawDotCursor,
};

export function registerCursorType(kind, drawer) {
  cursorDrawers[kind] = drawer;
}

function applyStyle(c, style) {
  c.lineCap = style.cap;
  c.lineJoin = style.join;
  c.lineWidth = style.width;
  c.strokeStyle = style.stroke;
  c.globalAlpha = style.alpha;
  c.globalCompositeOperation = style.composite;
}

function resetStyle(c) {
  c.globalAlpha = 1;
  c.globalCompositeOperation = 'source-over';
}

function tracePolyline(c, op, progress) {
  const { pts, cum } = op;
  const n = cum.length;
  c.moveTo(pts[0], pts[1]);
  if (n === 1) {
    c.lineTo(pts[0] + 0.01, pts[1]);
    return;
  }
  if (progress >= 1) {
    for (let i = 1; i < n; i++) c.lineTo(pts[2 * i], pts[2 * i + 1]);
    return;
  }
  const target = op.len * progress;
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (cum[mid] <= target) lo = mid;
    else hi = mid - 1;
  }
  for (let i = 1; i <= lo; i++) c.lineTo(pts[2 * i], pts[2 * i + 1]);
  if (lo < n - 1) {
    const seg = cum[lo + 1] - cum[lo];
    const f = seg > 0 ? (target - cum[lo]) / seg : 0;
    c.lineTo(pts[2 * lo] + f * (pts[2 * lo + 2] - pts[2 * lo]), pts[2 * lo + 1] + f * (pts[2 * lo + 3] - pts[2 * lo + 1]));
  }
}

function drawStroke(c, op, style, progress) {
  if (progress <= 0) return;
  applyStyle(c, style);
  c.beginPath();
  tracePolyline(c, op, progress);
  c.stroke();
  resetStyle(c);
}

function drawDotCursor(c, pos, cursor) {
  const r = cursor.radius;
  c.globalAlpha = pos.down ? 0.28 : 0.14;
  c.fillStyle = cursor.color;
  c.beginPath();
  c.arc(pos.x, pos.y, r * 2.4, 0, Math.PI * 2);
  c.fill();
  c.globalAlpha = 1;
  c.fillStyle = cursor.color;
  c.beginPath();
  c.arc(pos.x, pos.y, pos.down ? r : r * 0.7, 0, Math.PI * 2);
  c.fill();
}

function upperBound(ops, t) {
  let lo = 0;
  let hi = ops.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (ops[mid].t0 <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

// ------------------------------------------------------------------ renderer

export class Renderer {
  /**
   * @param {HTMLCanvasElement} canvas target canvas (its pixel size is set via resize())
   * @param {{showPen?: boolean, snapshots?: boolean, transparent?: boolean}} [options]
   */
  constructor(canvas, { showPen = false, snapshots = true, transparent = false } = {}) {
    this.canvas = canvas;
    this.transparent = Boolean(transparent);
    const ctxOpts = { alpha: this.transparent };
    this.ctx = canvas.getContext('2d', ctxOpts);
    if (!this.ctx) throw new Error('Unable to acquire 2D canvas context.');
    this.layer = document.createElement('canvas');
    this.lctx = this.layer.getContext('2d', ctxOpts);
    if (!this.lctx) throw new Error('Unable to acquire offscreen 2D canvas context.');
    this._showPen = showPen;
    this.useSnapshots = snapshots;
    this.drawing = null;
    this.preview = null;
    this.scaleX = 1;
    this.scaleY = 1;
    this.scale = 1;
    this.dirty = true;
    this.lastTime = -1;
    this.lastOverlay = null;
    this.committed = 0;
    this.committedEnd = 0;
    this.styles = { layer: [], display: [] };
    this.snaps = [];
    this.snapEvery = Infinity;
    this.maxSnaps = 0;
    this.syncSize();
  }

  get showPen() {
    return this._showPen;
  }

  set showPen(v) {
    const next = Boolean(v);
    if (this._showPen !== next) {
      this._showPen = next;
      this.lastTime = -1;
    }
  }

  syncSize() {
    if (this.layer.width !== this.canvas.width) this.layer.width = this.canvas.width;
    if (this.layer.height !== this.canvas.height) this.layer.height = this.canvas.height;
    if (this.drawing) {
      this.scaleX = this.canvas.width / this.drawing.width;
      this.scaleY = this.canvas.height / this.drawing.height;
      this.scale = this.scaleX;
    } else {
      this.scaleX = 1;
      this.scaleY = 1;
      this.scale = 1;
    }
    this.dirty = true;
    this.lastTime = -1;
    this.planSnapshots();
  }

  resize(pixelWidth, pixelHeight) {
    const w = Math.max(1, Math.round(pixelWidth));
    const h = Math.max(1, Math.round(pixelHeight));
    if (this.canvas.width === w && this.canvas.height === h) return false;
    this.canvas.width = w;
    this.canvas.height = h;
    this.syncSize();
    return true;
  }

  setDrawing(drawing) {
    this.drawing = drawing;
    this.preview = null;
    let grainStyles = 0;
    for (let i = 0; i < drawing.styles.length; i++) {
      if (drawing.styles[i].texture === 'grain') grainStyles++;
    }
    // Cap per-style procedural grain CanvasPatterns so high-colour-count modes never stall the UI.
    const allowGrain = grainStyles > 0 && grainStyles <= 32;
    this.styles.layer = drawing.styles.map((s) => this.resolveStyle(this.lctx, s, allowGrain));
    this.styles.display = allowGrain ? drawing.styles.map((s) => this.resolveStyle(this.ctx, s, allowGrain)) : this.styles.layer;
    this.syncSize();
  }

  showPreview(source) {
    this.drawing = null;
    this.preview = source;
    this.dirty = true;
    this.lastTime = -1;
    this.clearSnapshots();
    this.paintPreview();
  }

  resolveStyle(ctx, s, allowGrain = true) {
    let alpha = s.alpha == null ? 1 : s.alpha;
    const composite = s.composite || 'source-over';
    let stroke = s.color;
    if (s.texture === 'grain') {
      const grain = s.grain == null ? 0.7 : s.grain;
      if (allowGrain) {
        stroke = createGrainPattern(ctx, s.color, grain, s.grainCell || 2) || s.color;
      } else {
        alpha = Math.min(1, alpha * (0.55 + 0.45 * grain));
      }
    }
    return {
      stroke,
      width: s.width,
      alpha,
      composite,
      cap: s.cap || 'round',
      join: s.join || 'round',
      batchable: alpha >= 1 && composite === 'source-over',
    };
  }

  applyView(c) {
    c.setTransform(this.scaleX, 0, 0, this.scaleY, 0, 0);
  }

  // --------------------------------------------------------------- snapshots

  planSnapshots() {
    this.clearSnapshots();
    const n = this.drawing ? this.drawing.ops.length : 0;
    const bytes = Math.max(1, this.layer.width * this.layer.height * 4);
    const slots = this.useSnapshots ? Math.min(SNAP_MAX, Math.floor(SNAP_BUDGET_BYTES / bytes)) : 0;
    this.maxSnaps = slots;
    this.snapEvery = slots > 0 && n > SNAP_MIN_OPS ? Math.max(SNAP_MIN_OPS, Math.ceil(n / (slots + 1))) : Infinity;
  }

  clearSnapshots() {
    for (const s of this.snaps) {
      s.canvas.width = 0;
      s.canvas.height = 0;
    }
    this.snaps = [];
  }

  takeSnapshot() {
    if (this.snaps.length >= this.maxSnaps) return;
    if (this.drawing && this.committed >= this.drawing.ops.length) return;
    if (this.snaps.some((s) => s.count === this.committed)) return;
    const canvas = document.createElement('canvas');
    canvas.width = this.layer.width;
    canvas.height = this.layer.height;
    const c = canvas.getContext('2d', { alpha: this.transparent });
    if (!c) return;
    c.drawImage(this.layer, 0, 0);
    this.snaps.push({ count: this.committed, end: this.committedEnd, canvas });
  }

  bestSnapshot(t, limit, after) {
    let best = null;
    for (const s of this.snaps) {
      if (s.end <= t && s.count <= limit && s.count > after && (!best || s.count > best.count)) best = s;
    }
    return best;
  }

  restoreSnapshot(snap) {
    const c = this.lctx;
    c.setTransform(1, 0, 0, 1, 0, 0);
    resetStyle(c);
    if (this.transparent && typeof c.clearRect === 'function') c.clearRect(0, 0, this.layer.width, this.layer.height);
    c.drawImage(snap.canvas, 0, 0);
    this.committed = snap.count;
    this.committedEnd = snap.end;
  }

  // ------------------------------------------------------------------ frames

  render(t = 0) {
    const d = this.drawing;
    if (!d) {
      this.paintPreview();
      return;
    }
    const time = Math.min(Math.max(t, 0), d.duration);
    if (!this.dirty && time === this.lastTime && d.overlay === this.lastOverlay) return;
    if (this.dirty || time < this.committedEnd) this.rebuild(time);
    else this.advance(time);

    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    if (this.transparent && typeof ctx.clearRect === 'function') {
      ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    }
    ctx.drawImage(this.layer, 0, 0);
    this.drawLive(time);
    if (d.overlay && !this.transparent) {
      paintOverlay(ctx, this.canvas.width, this.canvas.height, d.overlay, this.scale);
    }
    const hideAfter = d.cursor && d.cursor.hideAfter != null ? d.cursor.hideAfter : d.duration;
    if (this.showPen && d.cursor && time > 0 && time < d.duration && time < hideAfter) {
      this.drawPen(time);
    }
    this.lastTime = time;
    this.lastOverlay = d.overlay;
  }

  rebuild(t) {
    const d = this.drawing;
    this.dirty = false;
    const ops = d.ops;
    let k = 0;
    while (k < ops.length && ops[k].t1 <= t) k++;

    const snap = this.bestSnapshot(t, k, -1);
    if (snap) {
      this.restoreSnapshot(snap);
    } else {
      paintBackground(this.lctx, this.layer.width, this.layer.height, d.background, this.scale, this.transparent);
      this.committed = 0;
      this.committedEnd = 0;
    }
    this.commit(k);
  }

  advance(t) {
    const ops = this.drawing.ops;
    let k = this.committed;
    while (k < ops.length && ops[k].t1 <= t) k++;
    if (k === this.committed) return;
    const snap = this.bestSnapshot(t, k, this.committed + SNAP_SKIP_MIN);
    if (snap) this.restoreSnapshot(snap);
    this.commit(k);
  }

  commit(to) {
    const totalOps = this.drawing.ops.length;
    while (this.committed < to) {
      const nextSnap = this.snapEvery === Infinity ? Infinity : (Math.floor(this.committed / this.snapEvery) + 1) * this.snapEvery;
      const stop = Math.min(to, nextSnap);
      this.commitRange(stop);
      if (stop === nextSnap && stop < totalOps && this.snaps.length < this.maxSnaps) {
        this.takeSnapshot();
      }
    }
  }

  /** Paint ops [committed, to) with stateful style tracking (eliminates redundant state resets). */
  commitRange(to) {
    const c = this.lctx;
    const ops = this.drawing.ops;
    const styles = this.styles.layer;
    this.applyView(c);
    let activeStyle = null;
    let i = this.committed;
    while (i < to) {
      const op = ops[i];
      if (op.type === 'stroke') {
        const style = styles[op.style];
        if (style !== activeStyle) {
          applyStyle(c, style);
          activeStyle = style;
        }
        if (style.batchable) {
          c.beginPath();
          let points = 0;
          let j = i;
          while (j < to && ops[j].type === 'stroke' && ops[j].style === op.style && points < MAX_BATCH_POINTS) {
            tracePolyline(c, ops[j], 1);
            points += ops[j].cum.length;
            if (ops[j].t1 > this.committedEnd) this.committedEnd = ops[j].t1;
            j++;
          }
          c.stroke();
          i = j;
        } else {
          // Non-batchable (alpha < 1 or blend mode): stroke individually while keeping active style set.
          c.beginPath();
          tracePolyline(c, op, 1);
          c.stroke();
          if (op.t1 > this.committedEnd) this.committedEnd = op.t1;
          i++;
        }
      } else {
        if (activeStyle) {
          resetStyle(c);
          activeStyle = null;
        }
        this.drawOp(c, op, styles[op.style], 1);
        if (op.t1 > this.committedEnd) this.committedEnd = op.t1;
        i++;
      }
    }
    if (activeStyle) resetStyle(c);
    this.committed = to;
  }

  drawOp(c, op, style, progress) {
    const drawer = opDrawers[op.type];
    if (drawer) drawer(c, op, style, progress);
  }

  drawLive(t) {
    const ops = this.drawing.ops;
    const hi = upperBound(ops, t);
    if (hi <= this.committed) return;
    const c = this.ctx;
    this.applyView(c);
    const styles = this.styles.display;
    for (let i = this.committed; i < hi; i++) {
      const op = ops[i];
      const span = op.t1 - op.t0;
      const progress = span <= 0 ? 1 : Math.min(1, (t - op.t0) / span);
      this.drawOp(c, op, styles[op.style], progress);
    }
  }

  drawPen(t) {
    const d = this.drawing;
    const pos = penState(d, t);
    if (!pos) return;
    const drawer = cursorDrawers[d.cursor.kind || 'dot'];
    if (!drawer) return;
    const c = this.ctx;
    this.applyView(c);
    drawer(c, pos, d.cursor, this.scale);
    resetStyle(c);
  }

  paintPreview() {
    const c = this.ctx;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.globalAlpha = 1;
    c.globalCompositeOperation = 'source-over';
    c.fillStyle = '#ffffff';
    c.fillRect(0, 0, this.canvas.width, this.canvas.height);
    if (this.preview) {
      c.globalAlpha = 0.4;
      c.drawImage(this.preview, 0, 0, this.canvas.width, this.canvas.height);
      c.globalAlpha = 1;
    }
  }

  destroy() {
    this.clearSnapshots();
    this.layer.width = 0;
    this.layer.height = 0;
    this.drawing = null;
    this.preview = null;
    this.lastTime = -1;
  }
}
