import test from 'node:test';
import assert from 'node:assert/strict';

import { MODES, getMode, analysisKey } from '../src/modes/index.js';
import { sketchMode } from '../src/modes/sketch.js';
import { painterMode } from '../src/modes/painter.js';
import { onelineMode } from '../src/modes/oneline.js';
import { stringMode, THREADS } from '../src/modes/string.js';
import { whiteboardMode } from '../src/modes/whiteboard.js';
import { Settings, defaultsFor } from '../src/ui/settings.js';
import { CancelledError } from '../src/core/job.js';

// A small colourful test picture: blue-to-teal background, a red disc, a dark bar.
function makeImage(w = 200, h = 150, id = 1) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      let r = 40 + (x / w) * 60;
      let g = 110 + (y / h) * 70;
      let b = 190 - (x / w) * 60;
      if (Math.hypot(x - w * 0.4, y - h * 0.45) < h * 0.28) [r, g, b] = [215, 50, 60];
      if (x > w * 0.62 && x < w * 0.7 && y > h * 0.2 && y < h * 0.85) [r, g, b] = [25, 25, 35];
      data[o] = r; data[o + 1] = g; data[o + 2] = b; data[o + 3] = 255;
    }
  }
  return { id, name: 'test', width: w, height: h, canvas: { width: w, height: h, tag: 'source-canvas' }, getImageData: () => ({ data }) };
}

const paramsOf = (mode, over = {}) => ({ ...defaultsFor(mode), ...over });
const analyze = (mode, image, params) => mode.analyze(image, params, { onProgress() {} });

// --------------------------------------------------------------- registry

test('all six modes are registered, available and consistent', () => {
  assert.deepEqual(MODES.map((m) => m.id), ['sketch', 'portrait', 'painter', 'oneline', 'string', 'whiteboard']);
  assert.ok(MODES.every((m) => m.available && typeof m.analyze === 'function' && typeof m.build === 'function' && m.label && m.tagline));
  assert.equal(new Set(MODES.map((m) => m.ink)).size, 6, 'every mode has its own ink colour');
  assert.equal(getMode('nope').id, 'sketch', 'unknown ids fall back to the first mode');
});

test('controls and presets only contain valid values', () => {
  for (const mode of MODES) {
    const controls = mode.controls.filter((c) => c.id);
    const ids = new Set(controls.map((c) => c.id));
    assert.equal(ids.size, controls.length, `${mode.id}: control ids are unique`);
    const valid = (c, v) => {
      if (c.type === 'range') return typeof v === 'number' && v >= c.min && v <= c.max;
      if (c.type === 'select') return c.options.some((o) => o.value === v);
      if (c.type === 'color') return /^#[0-9a-f]{6}$/i.test(v);
      if (c.type === 'toggle') return typeof v === 'boolean';
      return false;
    };
    for (const c of controls) assert.ok(valid(c, c.default), `${mode.id}.${c.id} default ${c.default} is valid`);
    for (const preset of mode.presets) {
      for (const [id, v] of Object.entries(preset.values)) {
        const c = controls.find((x) => x.id === id);
        assert.ok(c, `${mode.id} preset "${preset.label}" refers to unknown control ${id}`);
        assert.ok(valid(c, v), `${mode.id} preset "${preset.label}" has an invalid ${id}: ${v}`);
      }
    }
  }
});

test('analysis cache keys: only analysis parameters matter, Sketch and Whiteboard share', () => {
  const image = makeImage();
  const base = paramsOf(sketchMode);
  assert.equal(analysisKey(sketchMode, image, base), analysisKey(sketchMode, image, { ...base, wobble: 9, lineColor: '#ff0000', penStyle: 'chalk' }));
  assert.notEqual(analysisKey(sketchMode, image, base), analysisKey(sketchMode, image, { ...base, detail: 20 }));
  assert.notEqual(analysisKey(sketchMode, image, base), analysisKey(sketchMode, makeImage(200, 150, 2), base));
  assert.equal(
    analysisKey(sketchMode, image, paramsOf(sketchMode, { detail: 33, edgeThreshold: 21 })),
    analysisKey(whiteboardMode, image, paramsOf(whiteboardMode, { detail: 33, edgeThreshold: 21 })),
    'Whiteboard reuses the Sketch analysis'
  );
  const s = paramsOf(stringMode);
  assert.equal(analysisKey(stringMode, image, s), analysisKey(stringMode, image, { ...s, lines: 1000, thickness: 2 }), 'line count and thickness are not part of the key');
  assert.notEqual(analysisKey(stringMode, image, s), analysisKey(stringMode, image, { ...s, opacity: 20 }));
  const o = paramsOf(onelineMode);
  assert.equal(analysisKey(onelineMode, image, o), analysisKey(onelineMode, image, { ...o, thickness: 3, smoothness: 0, lineColor: '#ffffff' }));
  assert.notEqual(analysisKey(onelineMode, image, o), analysisKey(onelineMode, image, { ...o, dots: 5000 }));
});

test('settings sanitise stored values for the new modes too', () => {
  globalThis.window = { addEventListener() {} };
  globalThis.localStorage = {
    getItem: () => JSON.stringify({ mode: 'string', params: { string: { nails: 99999, thread: 'laser', opacity: 'x', showNails: 3 }, painter: { layers: 4.6, canvas: 'cream' } } }),
    setItem() {},
  };
  const settings = new Settings(MODES);
  assert.equal(settings.mode, 'string');
  const p = settings.params(stringMode);
  assert.equal(p.nails, 300);
  assert.equal(p.thread, 'black');
  assert.equal(p.opacity, 8);
  assert.equal(p.showNails, true);
  assert.equal(settings.params(painterMode).layers, 4.6);
  delete globalThis.window;
  delete globalThis.localStorage;
});

// ------------------------------------------------------------------ painter

test('painter: layered strokes, shared styles, cached geometry, overlay', async () => {
  const image = makeImage();
  const params = paramsOf(painterMode, { brushMax: 30, brushMin: 5, layers: 3 });
  const analysis = await analyze(painterMode, image, params);
  assert.equal(analysis.layers.length, 3);
  assert.ok(analysis.layers.every((l, i) => i === 0 || l.radius < analysis.layers[i - 1].radius), 'brushes shrink layer by layer');

  const d1 = painterMode.build(analysis, params, { image });
  assert.ok(d1.ops.length > 100);
  assert.ok(d1.styles.length < d1.ops.length, 'strokes of similar colour share a style');
  for (let i = 1; i < d1.ops.length; i++) assert.ok(d1.ops[i].t0 >= d1.ops[i - 1].t0 - 1e-9, 'ops are in time order');
  assert.ok(d1.duration >= 12000 && d1.duration <= 36500, `duration ${d1.duration}`);
  assert.ok(d1.overlay && d1.overlay.texture === 'weave' && d1.overlay.strength > 0);
  assert.match(d1.meta.status, /brush strokes in 3 layers/);

  const d2 = painterMode.build(analysis, { ...params, colorJitter: 90, canvasTexture: 0, canvas: 'charcoal' }, { image });
  assert.equal(d2.overlay, null);
  assert.equal(d2.background.color, '#2b2d33');
  assert.equal(d2.ops[0].pts, d1.ops[0].pts, 'colour changes reuse the cached stroke geometry');
  const d3 = painterMode.build(analysis, { ...params, randomness: 80 }, { image });
  assert.notEqual(d3.ops[0].pts, d1.ops[0].pts, 'randomness rebuilds the geometry');
  assert.ok(d1.styles.every((s) => /^#[0-9a-f]{6}$/.test(s.color) && s.width > 0));
});

test('painter analysis can be cancelled', async () => {
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(() => painterMode.analyze(makeImage(), paramsOf(painterMode), { signal: ac.signal }), CancelledError);
});

// ----------------------------------------------------------------- one-line

test('one-line: a single unbroken path through the dots', async () => {
  const image = makeImage();
  const params = paramsOf(onelineMode, { dots: 2000 });
  const analysis = await analyze(onelineMode, image, params);
  assert.equal(analysis.xy.length / 2, 2000);
  assert.equal(new Set(analysis.order).size, 2000, 'every dot is visited exactly once');

  const drawing = onelineMode.build(analysis, params, { image });
  assert.ok(drawing.ops.length > 5, 'the line is split into short chunks for fast playback');
  assert.equal(drawing.styles.length, 1);
  for (let i = 1; i < drawing.ops.length; i++) {
    const a = drawing.ops[i - 1];
    const b = drawing.ops[i];
    assert.ok(Math.hypot(a.pts[a.pts.length - 2] - b.pts[0], a.pts[a.pts.length - 1] - b.pts[1]) < 1e-3, `the line never lifts (chunk ${i})`);
    assert.ok(Math.abs(a.t1 - b.t0) < 1e-6, 'and never pauses');
  }
  assert.equal(drawing.penOps.length, drawing.ops.length);
  assert.match(drawing.meta.status, /2,000 dots/);

  const straight = onelineMode.build(analysis, { ...params, smoothness: 0 }, { image });
  const curved = onelineMode.build(analysis, { ...params, smoothness: 100 }, { image });
  const points = (d) => d.ops.reduce((n, o) => n + o.cum.length, 0);
  assert.ok(points(curved) > points(straight) * 1.5, 'smoothing adds curve points');
  const dark = onelineMode.build(analysis, { ...params, background: '#101010' }, { image });
  assert.notEqual(dark.cursor.color, drawing.cursor.color, 'the pen tip colour adapts to the background');
  assert.equal(onelineMode.build(analysis, { ...params, showPen: false }, { image }).cursor, null);
});

test('one-line: a blank picture yields an empty, explained drawing', async () => {
  const blank = { ...makeImage(60, 40), getImageData: () => ({ data: new Uint8ClampedArray(60 * 40 * 4).fill(255) }) };
  const params = paramsOf(onelineMode, { dots: 2000 });
  const analysis = await analyze(onelineMode, blank, params);
  assert.equal(analysis.order.length, 0);
  const drawing = onelineMode.build(analysis, params, { image: blank });
  assert.equal(drawing.ops.length, 0);
  assert.match(drawing.meta.emptyMessage, /No dots/);
  assert.ok(drawing.duration > 0);
});

// -------------------------------------------------------------- string art

test('string art: one continuous thread, prefix reuse, ink-conserving thickness', async () => {
  const image = makeImage(200, 200);
  const params = paramsOf(stringMode, { nails: 150, lines: 1200 });
  const analysis = await analyze(stringMode, image, params);
  assert.ok(analysis.count > 200 && analysis.count <= 1200);
  assert.equal(analysis.threads, 1);

  const drawing = stringMode.build(analysis, params, { image });
  assert.equal(drawing.ops[0].type, 'nails', 'nails come first');
  assert.equal(drawing.ops[0].xs.length, 150);
  const lines = drawing.ops.filter((o) => o.type === 'stroke');
  assert.equal(lines.length, Math.min(1200, analysis.count));
  for (let i = 1; i < lines.length; i++) {
    assert.deepEqual(Array.from(lines[i].pts.slice(0, 2)), Array.from(lines[i - 1].pts.slice(2, 4)), 'each line starts at the nail the last one ended on');
  }
  const meta = drawing.meta.string;
  assert.equal(meta.threads[0].sequence.length, lines.length + 1);
  assert.equal(meta.nails, 150);
  assert.equal(meta.positions.xs.length, 150);

  // covers(): fewer lines are covered, more lines than computed are not (unless the thread ran out of work)
  assert.ok(stringMode.covers(analysis, { ...params, lines: 1000 }));
  const full = { count: 1200, requested: 1200 };
  assert.ok(!stringMode.covers(full, { lines: 3000 }));
  assert.ok(stringMode.covers({ count: 800, requested: 1200 }, { lines: 3000 }), 'ran out of useful lines: asking for more cannot help');

  const fewer = stringMode.build(analysis, { ...params, lines: 1000 }, { image });
  const fewerLines = fewer.ops.filter((o) => o.type === 'stroke');
  assert.equal(fewerLines.length, Math.min(1000, analysis.count));
  fewerLines.forEach((o, i) => assert.deepEqual(Array.from(o.pts), Array.from(lines[i].pts)), 'lowering the line count is an exact prefix');

  // thickness changes the look, not the total ink: alpha * width stays constant
  const ink = (thickness) => {
    const s = stringMode.build(analysis, { ...params, thickness }, { image }).styles[0];
    return s.alpha * s.width;
  };
  assert.ok(Math.abs(ink(0.5) - ink(1)) < 1e-9 && Math.abs(ink(1) - ink(2)) < 1e-9, 'ink is conserved');
  assert.ok(stringMode.build(analysis, { ...params, showNails: false }, { image }).ops.every((o) => o.type === 'stroke'));
  assert.match(drawing.meta.status, /lines wound/);
});

test('string art: every thread palette and both frames build', async () => {
  const image = makeImage(160, 160);
  for (const thread of Object.keys(THREADS)) {
    for (const shape of ['circle', 'square']) {
      const params = paramsOf(stringMode, { thread, shape, nails: 150, lines: 700 });
      const analysis = await analyze(stringMode, image, params);
      const d = stringMode.build(analysis, params, { image });
      const expectedThreads = THREADS[thread].threads.length;
      assert.equal(d.styles.length, expectedThreads, `${thread}/${shape}`);
      assert.equal(d.meta.string.threads.length, expectedThreads);
      assert.ok(d.ops.length > 50, `${thread}/${shape} drew lines`);
      if (thread === 'cmy') assert.ok(d.styles.every((s) => s.composite === 'multiply'), 'CMY threads multiply like ink');
      if (thread === 'rgb') assert.ok(d.styles.every((s) => s.composite === 'lighter'), 'RGB threads add light');
      assert.equal(d.background.color, THREADS[thread].background);
    }
  }
});

// --------------------------------------------------------------- whiteboard

test('whiteboard: marker outline, hand, then the colour reveal', async () => {
  const image = makeImage();
  const params = paramsOf(whiteboardMode);
  const analysis = await analyze(whiteboardMode, image, params);
  const sketch = sketchMode.build(analysis, paramsOf(sketchMode), { image });
  assert.ok(sketch.ops.length >= 2, 'the Sketch Replay analysis is directly usable');

  const drawing = whiteboardMode.build(analysis, params, { image });
  const reveal = drawing.ops.find((o) => o.type === 'reveal');
  assert.ok(reveal, 'there is a colour reveal');
  assert.equal(reveal.source, image.canvas, 'the reveal paints the original image');
  assert.equal(reveal.mode, 'fade');
  const strokes = drawing.ops.filter((o) => o.type === 'stroke');
  const outlineEnd = Math.max(...strokes.filter((o) => drawing.styles[o.style].alpha > 0).map((o) => o.t1));
  assert.ok(reveal.t0 > outlineEnd, 'colours come in after the outline is finished');
  assert.ok(drawing.duration > reveal.t1, 'the finished picture holds for a moment');
  for (let i = 1; i < drawing.ops.length; i++) assert.ok(drawing.ops[i].t0 >= drawing.ops[i - 1].t0 - 1e-9);

  const exit = strokes[strokes.length - 1];
  assert.equal(drawing.styles[exit.style].alpha, 0, 'the hand leaves along an invisible path');
  assert.ok(exit.pts[exit.pts.length - 2] > drawing.width, 'and exits to the right');
  assert.equal(drawing.cursor.kind, 'hand');
  assert.equal(drawing.cursor.color, params.markerColor);

  const wiped = whiteboardMode.build(analysis, { ...params, fill: 'wipe', showHand: false, board: 'grid', markerColor: '#c62f2f' }, { image });
  assert.equal(wiped.ops.find((o) => o.type === 'reveal').mode, 'wipe');
  assert.equal(wiped.cursor, null);
  assert.equal(wiped.background.texture, 'whiteboard-grid');
  assert.equal(wiped.styles[0].color, '#c62f2f');
});
