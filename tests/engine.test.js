import test from 'node:test';
import assert from 'node:assert/strict';

import { mulberry32 } from '../src/core/noise.js';
import {
  createDrawing, addStyle, addStroke, addChunkedPath, strokeGeometry, finalizeDrawing, pointAtLength, penPosition,
} from '../src/engine/drawOps.js';
import { Renderer, registerCursorType, registerOpType } from '../src/engine/renderer.js';
import { Playback } from '../src/engine/playback.js';

// -------------------------------------------------------- mock 2D canvas
// Records every stroked sub-path so tests can assert exactly what was painted.

function makeCanvas() {
  const canvas = { width: 300, height: 200, ctx: null };
  canvas.getContext = () => {
    if (!canvas.ctx) canvas.ctx = makeContext(canvas);
    return canvas.ctx;
  };
  return canvas;
}

function makeContext(canvas) {
  const ctx = {
    canvas,
    painted: [],
    clears: 0,
    subpaths: [],
    current: null,
    globalAlpha: 1,
    setTransform() {},
    beginPath() { ctx.subpaths = []; ctx.current = null; },
    moveTo(x, y) { ctx.current = [x, y]; ctx.subpaths.push(ctx.current); },
    lineTo(x, y) { ctx.current.push(x, y); },
    arc() {}, fill() {}, clip() {}, save() {}, restore() {}, putImageData() {}, rect() {}, ellipse() {}, fillText() {},
    strokeCalls: 0,
    overlayFills: [],
    createPattern: () => ({}),
    createRadialGradient: () => ({ addColorStop() {} }),
    createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
    fillRect(x, y, w, h) {
      const full = x === 0 && y === 0 && w === canvas.width && h === canvas.height;
      const composite = ctx.globalCompositeOperation || 'source-over';
      if (full && composite === 'source-over' && ctx.globalAlpha === 1) {
        ctx.painted = [];
        ctx.clears++;
      } else if (full) {
        ctx.overlayFills.push({ composite, alpha: ctx.globalAlpha });
      }
    },
    stroke() {
      ctx.strokeCalls++;
      for (const sp of ctx.subpaths) {
        ctx.painted.push({ pts: sp.slice(), width: ctx.lineWidth, composite: ctx.globalCompositeOperation || 'source-over', alpha: ctx.globalAlpha });
      }
    },
    drawImage(src) {
      if (src.ctx) ctx.painted = src.ctx.painted.slice();
    },
  };
  return ctx;
}

globalThis.document = { createElement: () => makeCanvas() };

// ----------------------------------------------------------- test drawing

/** 80 strokes in 3 style blocks, each drawn with 2 overlapping passes, like Pencil/Chalk. */
function makeDrawing() {
  const rand = mulberry32(99);
  const d = createDrawing({
    width: 600,
    height: 400,
    background: { color: '#fff' },
    cursor: { color: '#00f', radius: 3 },
  });
  const styles = [0, 1, 2].map((i) => addStyle(d, { color: '#000', width: 1 + i }));
  let t = 0;
  for (let i = 0; i < 80; i++) {
    const x = rand() * 500;
    const y = rand() * 300;
    const pts = [x, y];
    for (let k = 1; k < 8; k++) pts.push(pts[2 * k - 2] + rand() * 30 - 10, pts[2 * k - 1] + rand() * 30 - 10);
    const dur = 20 + rand() * 80;
    const block = Math.floor(i / 27);
    addStroke(d, Float32Array.from(pts), styles[block], t, t + dur, false);
    addStroke(d, Float32Array.from(pts.map((v, j) => v + (j % 2 ? 0.37 : -0.21))), styles[(block + 1) % 3], t, t + dur, true);
    t += dur + rand() * 30;
  }
  return finalizeDrawing(d);
}

/** Verify the display canvas holds exactly the ops that should be visible at time t. */
function assertFrame(renderer, drawing, t, label) {
  const painted = renderer.canvas.ctx.painted;
  let expected = 0;
  for (const op of drawing.ops) {
    if (op.t0 > t) continue;
    const span = op.t1 - op.t0;
    const p = span <= 0 ? 1 : Math.min(1, (t - op.t0) / span);
    if (p <= 0) continue;
    expected++;
    const end = pointAtLength(op, op.len * p);
    const matches = painted.filter(
      (sp) =>
        Math.abs(sp.pts[0] - op.pts[0]) < 1e-3 &&
        Math.abs(sp.pts[1] - op.pts[1]) < 1e-3 &&
        Math.abs(sp.pts[sp.pts.length - 2] - end.x) < 1e-2 &&
        Math.abs(sp.pts[sp.pts.length - 1] - end.y) < 1e-2
    );
    assert.equal(matches.length, 1, `${label}: op@${op.t0.toFixed(0)} painted ${matches.length}x at t=${t.toFixed(1)}`);
  }
  assert.equal(painted.length, expected, `${label}: no extra strokes at t=${t.toFixed(1)}`);
}

function makeRenderer(drawing) {
  const canvas = makeCanvas();
  const r = new Renderer(canvas, { showPen: true });
  r.resize(300, 200);
  r.setDrawing(drawing);
  return r;
}

// ------------------------------------------------------------------- tests

test('renderer: forward playback commits incrementally and shows exactly the right ops', () => {
  const drawing = makeDrawing();
  const r = makeRenderer(drawing);
  const layerCtx = r.layer.ctx;
  for (let t = 0; t <= drawing.duration + 50; t += 17.3) {
    r.render(t);
    assertFrame(r, drawing, Math.min(t, drawing.duration), 'forward');
  }
  assert.equal(layerCtx.clears, 1, 'the layer was built once, never rebuilt during forward play');
});

test('renderer: scrubbing backwards and jumping around gives identical frames', () => {
  const drawing = makeDrawing();
  const r = makeRenderer(drawing);
  const rand = mulberry32(5);
  const times = [drawing.duration, 0, drawing.duration * 0.5, drawing.duration * 0.25, drawing.duration * 0.9, 12.5, drawing.duration];
  for (let i = 0; i < 40; i++) times.push(rand() * drawing.duration);
  // exact op boundaries are the classic off-by-one trap
  for (const op of drawing.ops.slice(10, 40)) times.push(op.t0, op.t1, op.t1 - 0.001);
  for (const t of times) {
    r.render(t);
    assertFrame(r, drawing, t, 'scrub');
  }
});

test('renderer: resizing rebuilds and still shows the right frame', () => {
  const drawing = makeDrawing();
  const r = makeRenderer(drawing);
  const mid = drawing.duration * 0.6;
  r.render(mid);
  assert.equal(r.resize(450, 300), true);
  assert.equal(r.scale, 0.75);
  r.render(mid);
  assertFrame(r, drawing, mid, 'after resize');
  assert.equal(r.resize(450, 300), false, 'same size is a no-op');
});

test('renderer: batching merges same-style neighbours into few stroke calls', () => {
  const d = createDrawing({ width: 600, height: 400, background: { color: '#fff' } });
  const s = addStyle(d, { color: '#000', width: 1 });
  for (let i = 0; i < 500; i++) addStroke(d, Float32Array.from([i, 0, i + 5, 10]), s, i, i + 1, true);
  finalizeDrawing(d);
  const r = makeRenderer(d);
  let strokeCalls = 0;
  const layerCtx = r.layer.ctx;
  const original = layerCtx.stroke;
  layerCtx.stroke = () => {
    strokeCalls++;
    original();
  };
  r.render(d.duration);
  assert.ok(strokeCalls <= 2, `500 strokes committed in ${strokeCalls} stroke() calls`);
  assert.equal(layerCtx.painted.length, 500);
});

test('renderer: alpha styles are drawn one by one (so overlaps accumulate)', () => {
  const d = createDrawing({ width: 100, height: 100, background: { color: '#fff' } });
  const s = addStyle(d, { color: '#000', width: 1, alpha: 0.2 });
  for (let i = 0; i < 20; i++) addStroke(d, Float32Array.from([0, i, 50, i]), s, i, i + 1, true);
  finalizeDrawing(d);
  const r = makeRenderer(d);
  let strokeCalls = 0;
  const original = r.layer.ctx.stroke;
  r.layer.ctx.stroke = () => {
    strokeCalls++;
    original();
  };
  r.render(d.duration);
  assert.equal(strokeCalls, 20);
});

test('renderer: an empty drawing renders without error', () => {
  const d = createDrawing({ width: 100, height: 100, background: { color: '#fff' } });
  finalizeDrawing(d);
  d.duration = 1000;
  const r = makeRenderer(d);
  r.render(0);
  r.render(500);
  r.render(1000);
  assert.equal(r.canvas.ctx.painted.length, 0);
});

test('renderer: preview mode draws without a drawing', () => {
  const r = new Renderer(makeCanvas());
  r.showPreview(makeCanvas());
  r.render(0);
  assert.equal(r.drawing, null);
});

// ---------------------------------------------------------------- playback

globalThis.requestAnimationFrame = (fn) => setTimeout(() => fn(performance.now()), 8);
globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('playback: plays to the end, emits events, honours speed and restart', async () => {
  const frames = [];
  const pb = new Playback({ onFrame: (t) => frames.push(t) });
  const states = [];
  pb.on('state', (s) => states.push(s));
  pb.load(400, 0);
  assert.equal(pb.time, 0);

  pb.setSpeed(4);
  pb.play();
  assert.equal(pb.playing, true);
  await sleep(300);
  assert.equal(pb.ended, true);
  assert.equal(pb.playing, false);
  assert.deepEqual(states, ['playing', 'ended']);
  assert.equal(frames[frames.length - 1], 400);
  assert.ok(frames.every((t, i) => i === 0 || t >= frames[i - 1]), 'time never goes backwards');

  pb.play(); // from the end: starts over
  assert.ok(pb.time < 400);
  pb.pause();
  pb.restart({ autoplay: false });
  assert.equal(pb.time, 0);
  assert.equal(pb.playing, false);
  pb.destroy();
});

test('playback: seek, nudge and load keep time inside bounds', () => {
  const pb = new Playback({ onFrame() {} });
  pb.load(1000, 0.5);
  assert.equal(pb.time, 500);
  pb.seek(-20);
  assert.equal(pb.time, 0);
  pb.seekProgress(2);
  assert.equal(pb.time, 1000);
  pb.nudge(-0.25);
  assert.equal(pb.time, 750);
  pb.load(200, 0.75);
  assert.equal(pb.time, 150);
  pb.load(0, 0);
  pb.play();
  assert.equal(pb.playing, false, 'cannot play an empty drawing');
  pb.setSpeed(1000);
  assert.equal(pb.speed, 64);
});


// ------------------------------------------------- snapshots, overlay, registries

/** n strokes drawn one after another, all with the same style (so they batch). */
function makeLongDrawing(n) {
  const rand = mulberry32(17);
  const d = createDrawing({ width: 600, height: 400, background: { color: '#fff' } });
  const style = addStyle(d, { color: '#000', width: 1, alpha: 0.5 }); // alpha < 1: drawn one by one, like paint strokes
  for (let i = 0; i < n; i++) {
    const x = rand() * 560;
    const y = rand() * 360;
    addStroke(d, Float32Array.from([x, y, x + rand() * 30, y + rand() * 30]), style, i * 2, i * 2 + 1.5, true);
  }
  return finalizeDrawing(d);
}

test('renderer: snapshots keep scrubbing exact and cheap, forwards and backwards', () => {
  const drawing = makeLongDrawing(5000);
  const r = makeRenderer(drawing);
  assert.ok(r.snapEvery >= 1500 && r.snapEvery < 5000, `snapshot spacing ${r.snapEvery}`);
  for (let t = 0; t <= drawing.duration; t += drawing.duration / 40) r.render(t); // forward play
  r.render(drawing.duration);
  assert.ok(r.snaps.length >= 2 && r.snaps.length <= 10, `${r.snaps.length} snapshots taken during playback`);

  const layerCtx = r.layer.ctx;
  const rand = mulberry32(6);
  for (const frac of [0.97, 0.5, 0.31, 0.88, 0.05, 0.62]) {
    const t = drawing.duration * frac;
    layerCtx.strokeCalls = 0;
    r.render(t);
    assertFrame(r, drawing, t, `snapshot scrub ${frac}`);
    if (frac >= 0.31) assert.ok(layerCtx.strokeCalls < 5000 * 0.45, `scrub to ${frac} repainted only ${layerCtx.strokeCalls} strokes`);
  }
  for (let i = 0; i < 15; i++) {
    const t = rand() * drawing.duration;
    r.render(t);
    assertFrame(r, drawing, t, 'random snapshot scrub');
  }

  const plain = new Renderer(makeCanvas(), { snapshots: false });
  plain.resize(300, 200);
  plain.setDrawing(drawing);
  assert.equal(plain.snapEvery, Infinity);
  plain.render(drawing.duration);
  plain.render(drawing.duration * 0.9);
  assert.equal(plain.snaps.length, 0);

  r.resize(450, 300); // a resize invalidates the snapshots
  assert.equal(r.snaps.length, 0);
  r.render(drawing.duration * 0.7);
  assertFrame(r, drawing, drawing.duration * 0.7, 'after resize with snapshots');
});

test('renderer: texture overlay is laid over the frame with its blend mode', () => {
  const drawing = makeDrawing();
  drawing.overlay = { texture: 'weave', strength: 0.4, blend: 'overlay' };
  const r = makeRenderer(drawing);
  r.render(drawing.duration * 0.5);
  assertFrame(r, drawing, drawing.duration * 0.5, 'with overlay');
  const fills = r.canvas.ctx.overlayFills;
  assert.equal(fills.length, 1);
  assert.deepEqual(fills[0], { composite: 'overlay', alpha: 0.4 });
  assert.equal(r.canvas.ctx.globalCompositeOperation, 'source-over', 'blend mode is reset afterwards');
  drawing.overlay = { texture: 'weave', strength: 0, blend: 'overlay' };
  r.canvas.ctx.overlayFills.length = 0;
  r.render(drawing.duration * 0.6);
  assert.equal(r.canvas.ctx.overlayFills.length, 0, 'zero strength paints nothing');
});

test('renderer: styles with a blend mode are applied per stroke and then reset', () => {
  const d = createDrawing({ width: 100, height: 100, background: { color: '#fff' } });
  const plain = addStyle(d, { color: '#000', width: 1 });
  const multiply = addStyle(d, { color: '#0af', width: 2, alpha: 0.3, composite: 'multiply' });
  addStroke(d, Float32Array.from([0, 0, 50, 50]), plain, 0, 10, true);
  addStroke(d, Float32Array.from([0, 10, 50, 60]), multiply, 10, 20, true);
  addStroke(d, Float32Array.from([0, 20, 50, 70]), plain, 20, 30, true);
  finalizeDrawing(d);
  const r = makeRenderer(d);
  r.render(30);
  const painted = r.layer.ctx.painted;
  assert.deepEqual(painted.map((p) => p.composite), ['source-over', 'multiply', 'source-over']);
  assert.equal(painted[1].alpha, 0.3);
  assert.equal(r.layer.ctx.globalCompositeOperation, 'source-over');
  assert.equal(r.layer.ctx.globalAlpha, 1);
});

test('renderer: custom cursor kinds and op types plug in', () => {
  const d = createDrawing({ width: 200, height: 100, background: { color: '#fff' }, cursor: { kind: 'probe', tag: 7 } });
  const style = addStyle(d, { color: '#000', width: 1 });
  addStroke(d, Float32Array.from([10, 10, 110, 10]), style, 0, 100, true);
  const calls = [];
  registerOpType('mark', (c, op, st, progress) => calls.push(['op', op.label, Number(progress.toFixed(2))]));
  d.ops.push({ type: 'mark', t0: 100, t1: 200, label: 'M' });
  finalizeDrawing(d);

  const seen = [];
  registerCursorType('probe', (c, pos, cursor) => seen.push({ x: Math.round(pos.x), y: Math.round(pos.y), down: pos.down, tag: cursor.tag }));
  const r = makeRenderer(d);
  r.render(0);
  assert.equal(seen.length, 0, 'no cursor at t = 0');
  r.render(50);
  assert.deepEqual(seen[0], { x: 60, y: 10, down: true, tag: 7 });
  r.render(100);
  r.render(150);
  assert.deepEqual(calls[calls.length - 1], ['op', 'M', 0.5], 'custom ops get a partial progress while running');
  r.render(200);
  assert.deepEqual(calls[calls.length - 1], ['op', 'M', 1], 'and are committed at full progress once finished');
  const before = seen.length;
  r.render(d.duration);
  assert.equal(seen.length, before, 'no cursor once the drawing is finished');
  r.showPen = false;
  r.render(50);
  assert.equal(seen.length, before, 'cursor can be switched off');
});

test('drawOps: a chunked path is one continuous, evenly timed line', () => {
  const d = createDrawing({ width: 100, height: 100, background: { color: '#fff' } });
  const style = addStyle(d, { color: '#000', width: 1 });
  const pts = [];
  for (let i = 0; i <= 500; i++) pts.push(i * 0.5, Math.sin(i / 20) * 20 + 50);
  const added = addChunkedPath(d, Float32Array.from(pts), style, 100, 4100, 64);
  finalizeDrawing(d);
  assert.equal(added, d.ops.length);
  assert.ok(added >= 7 && added <= 9, `${added} chunks`);
  assert.equal(d.ops[0].t0, 100);
  assert.equal(d.ops[added - 1].t1, 4100);
  for (let i = 1; i < added; i++) {
    const a = d.ops[i - 1];
    const b = d.ops[i];
    assert.deepEqual(Array.from(b.pts.slice(0, 2)), Array.from(a.pts.slice(-2)), 'chunks share their end points');
    assert.ok(Math.abs(a.t1 - b.t0) < 1e-6);
  }
  const total = d.ops.reduce((n, o) => n + o.len, 0);
  assert.ok(Math.abs(total - strokeGeometry(Float32Array.from(pts)).len) < 0.01, 'no length is lost');
  const mid = penPosition(d, 2100);
  assert.ok(mid.down && mid.x > 100 && mid.x < 150);
  assert.equal(addChunkedPath(d, Float32Array.from([1, 2]), style, 0, 10), 0, 'a single point is not a path');
});
