import test from 'node:test';
import assert from 'node:assert/strict';
import { createDrawing, addStyle, addStroke, addChunkedPath, finalizeDrawing } from '../src/engine/drawOps.js';
import { buildSvg, collectPaths } from '../src/export/svg.js';
import { gifSize, gifFrameCount } from '../src/export/gif.js';

/** Very small well-formedness check: tags nest properly (the SVG only uses simple elements). */
function assertWellFormed(xml) {
  const stack = [];
  for (const m of xml.matchAll(/<(\/?)([a-zA-Z][\w-]*)([^>]*?)(\/?)>/g)) {
    const [, closing, name, , selfClosing] = m;
    if (selfClosing) continue;
    if (closing) assert.equal(stack.pop(), name, `closing </${name}> matches its opening tag`);
    else stack.push(name);
  }
  assert.deepEqual(stack, [], 'every tag is closed');
}

function sketchLike() {
  const d = createDrawing({ width: 400, height: 300, background: { color: '#fbf9f3' } });
  const ink = addStyle(d, { color: '#2d4fd6', width: 3.4, cap: 'round', join: 'round' });
  const halo = addStyle(d, { color: '#2d4fd6', width: 5, texture: 'grain', grain: 0.5, cap: 'round' });
  const hidden = addStyle(d, { color: '#000', width: 1, alpha: 0 });
  addStroke(d, Float32Array.of(10, 10, 60.26, 40, 120, 20), ink, 0, 400, true);
  addStroke(d, Float32Array.of(10, 10, 60, 40, 120, 20), halo, 0, 400, false);
  addStroke(d, Float32Array.of(200, 50, 300, 90), ink, 500, 800, true);
  addStroke(d, Float32Array.of(0, 0, 500, 500), hidden, 900, 1000, true); // invisible exit stroke
  return finalizeDrawing(d);
}

test('SVG: valid structure, one path per stroke, styles as classes, invisible strokes skipped', () => {
  const svg = buildSvg(sketchLike(), { title: 'A <test> & "more"' });
  assertWellFormed(svg);
  assert.match(svg, /^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" viewBox="0 0 400 300" width="400" height="300"/);
  assert.match(svg, /<title>A &lt;test&gt; &amp; &quot;more&quot;<\/title>/);
  assert.match(svg, /<rect width="100%" height="100%" fill="#fbf9f3"\/>/);
  assert.equal((svg.match(/<path /g) || []).length, 3, 'the alpha-0 stroke is left out');
  assert.match(svg, /\.s0\{stroke:#2d4fd6;stroke-width:3.4\}/);
  assert.match(svg, /\.s1\{stroke:#2d4fd6;stroke-width:5;stroke-opacity:0.5\}/, 'grain passes become semi-transparent strokes');
  assert.ok(!/\.s2/.test(svg));
  assert.match(svg, /d="M10 10 60.3 40 120 20"/, 'coordinates are rounded to one decimal');
  assert.ok(!/animation|pathLength/.test(svg), 'the static version has no animation');
});

test('SVG: a chunked one-line path merges back into a single path', () => {
  const d = createDrawing({ width: 200, height: 200, background: { color: '#fff' } });
  const style = addStyle(d, { color: '#111', width: 1 });
  const pts = [];
  for (let i = 0; i <= 400; i++) pts.push(i * 0.5, 100 + Math.sin(i / 15) * 40);
  const chunks = addChunkedPath(d, Float32Array.from(pts), style, 0, 5000, 64);
  finalizeDrawing(d);
  assert.ok(chunks >= 6);
  const paths = collectPaths(d);
  assert.equal(paths.length, 1, `${chunks} chunks become one path`);
  assert.equal(paths[0].points.length, pts.length, 'no points are lost or duplicated');
  assert.equal(paths[0].t0, 0);
  assert.equal(paths[0].t1, 5000);
});

test('SVG: the animated version draws on with CSS only and respects reduced motion', () => {
  const svg = buildSvg(sketchLike(), { animate: true });
  assertWellFormed(svg);
  assert.equal((svg.match(/pathLength="1"/g) || []).length, 3);
  assert.match(svg, /style="--d:400ms;--t:0ms"/);
  assert.match(svg, /style="--d:300ms;--t:500ms"/);
  assert.match(svg, /@keyframes draw/);
  assert.match(svg, /prefers-reduced-motion:reduce/);
  assert.ok(!/<script|onload|<animate/.test(svg), 'no scripts, pure CSS');
});

test('GIF export sizing helpers', () => {
  const d = { width: 1000, height: 750 };
  assert.deepEqual(gifSize(d, 480), { width: 480, height: 360 });
  assert.deepEqual(gifSize({ width: 300, height: 600 }, 640), { width: 600, height: 1200 }, 'never more than 2x the drawing size');
  assert.equal(gifFrameCount(6, 12), Math.round(4.8 * 12) + 1);
  assert.ok(gifFrameCount(1, 10) >= 2);
});
