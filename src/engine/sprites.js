/**
 * Original vector cursor artwork rendered via Path2D so it looks identical on screen,
 * in PNG exports, and in recorded videos:
 *   - `drawHandCursor`: whiteboard marker held by an artist's hand
 *   - `drawFountainCursor`: Lamy-style fountain pen & fine nib (with optional artist hand)
 *     for Portrait Artist mode
 *   - `drawBrushCursor`: fine-art studio paintbrush whose bristle tip adapts dynamically to
 *     each stroke's live paint colour and brush diameter in Painter mode
 */

const TILT = 0.52;
const FOUNTAIN_TILT = 0.88; // lower realistic right-handed sketching angle
const BRUSH_TILT = 0.74;

/** Palettes for the hand styles. */
export const HAND_STYLES = {
  skin: {
    label: 'Hand (light)',
    skin: '#f2c4a3', shade: '#dc9c77', line: '#8f5a40', sleeve: '#3d5a98', sleeveShade: '#2d4476', cuff: '#eef1f7', lineWidth: 1.5,
  },
  warm: {
    label: 'Hand (medium)',
    skin: '#c98b5b', shade: '#a4693f', line: '#5f371d', sleeve: '#2e6b62', sleeveShade: '#1f4f48', cuff: '#f3f1eb', lineWidth: 1.5,
  },
  deep: {
    label: 'Hand (deep)',
    skin: '#7c4b31', shade: '#5c331e', line: '#2d160b', sleeve: '#7a3f5c', sleeveShade: '#592b42', cuff: '#f0edf2', lineWidth: 1.5,
  },
  glove: {
    label: 'Cartoon glove',
    skin: '#ffffff', shade: '#dde2ea', line: '#151925', sleeve: '#d9384a', sleeveShade: '#b02a3a', cuff: '#ffffff', lineWidth: 3.2,
  },
};

function bar(x0, y0, x1, y1, w0, w1) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len = Math.hypot(dx, dy);
  const nx = -dy / len;
  const ny = dx / len;
  const pt = (x, y, w, s) => `${(x + nx * (w / 2) * s).toFixed(1)} ${(y + ny * (w / 2) * s).toFixed(1)}`;
  return `M ${pt(x0, y0, w0, 1)} L ${pt(x1, y1, w1, 1)} L ${pt(x1, y1, w1, -1)} L ${pt(x0, y0, w0, -1)} Z`;
}

const ARM = { x0: 58, y0: -122, x1: 262, y1: -268 };
const along = (t) => [ARM.x0 + (ARM.x1 - ARM.x0) * t, ARM.y0 + (ARM.y1 - ARM.y0) * t];

const PATHS = {
  forearm: bar(...along(0), ...along(0.78), 58, 52),
  cuff: bar(...along(0.5), ...along(0.6), 66, 66),
  sleeve: bar(...along(0.58), ...along(1.12), 74, 92),
  sleeveTrim: bar(...along(0.58), ...along(0.66), 75, 77),
  palm: 'M 4 -60 C 26 -50 60 -66 84 -100 C 100 -124 92 -156 66 -162 C 40 -168 14 -146 2 -118 Z',
  curl1: 'M 14 -62 C 30 -58 46 -64 50 -76 C 52 -86 42 -92 30 -88 C 18 -84 8 -76 14 -62 Z',
  curl2: 'M 36 -84 C 50 -82 64 -90 66 -102 C 67 -112 58 -116 48 -112 C 38 -108 30 -98 36 -84 Z',
  curl3: 'M 58 -108 C 70 -108 82 -116 82 -128 C 82 -136 74 -138 66 -134 C 58 -130 52 -120 58 -108 Z',
  index: 'M 28 -134 C 36 -126 26 -98 12 -64 C 8 -54 -6 -56 -4 -68 C 2 -88 8 -114 14 -130 C 17 -137 25 -137 28 -134 Z',
  thumb: 'M -30 -98 C -22 -112 -2 -106 10 -90 C 16 -80 10 -68 0 -70 C -12 -72 -22 -78 -32 -86 Z',
};

let cache = null;
function paths() {
  if (!cache) {
    cache = {};
    for (const [name, d] of Object.entries(PATHS)) cache[name] = new Path2D(d);
    // Whiteboard marker parts
    cache.barrel = new Path2D('M -9 -36 L 9 -36 L 9 -140 C 9 -150 -9 -150 -9 -140 Z');
    cache.nib = new Path2D('M -3.5 0 L 3.5 0 L 5.5 -13 L -5.5 -13 Z');
    cache.collar = new Path2D('M -5.5 -13 L 5.5 -13 L 9 -36 L -9 -36 Z');

    // Fountain pen parts (tip at 0,0 pointing along -Y)
    cache.fpNib = new Path2D('M 0 0 L 4.5 -14 L 3.4 -24 L -3.4 -24 L -4.5 -14 Z');
    cache.fpGrip = new Path2D('M -3.8 -24 L 3.8 -24 L 6.2 -54 L -6.2 -54 Z');
    cache.fpRing = new Path2D('M -6.3 -54 L 6.3 -54 L 6.8 -60 L -6.8 -60 Z');
    cache.fpBody = new Path2D('M -6.8 -60 L 6.8 -60 L 7.6 -170 C 7.6 -180 -7.6 -180 -7.6 -170 Z');
    cache.fpWindow = new Path2D('M -2 -82 L 2 -82 L 2 -104 L -2 -104 Z');
    cache.fpHighlight = new Path2D('M -4.2 -64 L -2 -64 L -2.3 -164 L -4.6 -164 Z');

    // Artist paintbrush parts (bristle tip at 0,0 pointing along -Y)
    cache.brTip = new Path2D('M 0 0 C 5 -5 7 -15 6 -24 L -6 -24 C -7 -15 -5 -5 0 0 Z');
    cache.brPaint = new Path2D('M 0 0 C 4 -4 5.5 -10 4.6 -15 L -4.6 -15 C -5.5 -10 -4 -4 0 0 Z');
    cache.brFerrule = new Path2D('M -6 -24 L 6 -24 L 5.4 -54 L -5.4 -54 Z');
    cache.brHandle = new Path2D('M -5.4 -54 L 5.4 -54 C 6.5 -95 4.2 -150 2.5 -205 C 1.8 -214 -1.8 -214 -2.5 -205 C -4.2 -150 -6.5 -95 -5.4 -54 Z');
    cache.brShine = new Path2D('M -3 -58 L -1.2 -58 L -1 -180 L -2.5 -180 Z');
  }
  return cache;
}

function part(c, path, fill, line, width) {
  c.fillStyle = fill;
  c.fill(path);
  if (line) {
    c.lineWidth = width;
    c.strokeStyle = line;
    c.stroke(path);
  }
}

/**
 * Cursor drawer registered under the kind "hand" (Whiteboard marker).
 */
export function drawHandCursor(c, pos, cursor) {
  const st = HAND_STYLES[cursor.style] || HAND_STYLES.skin;
  const p = paths();
  const k = cursor.scale || 1;
  const lift = pos.down ? 0 : 1;

  c.save();
  c.translate(pos.x, pos.y);
  c.scale(k, k);
  c.globalAlpha = pos.down ? 0.22 : 0.09;
  c.fillStyle = '#000';
  c.beginPath();
  c.ellipse(5 + lift * 4, 4 + lift * 2, pos.down ? 14 : 18, pos.down ? 5 : 6.5, 0, 0, Math.PI * 2);
  c.fill();
  c.globalAlpha = 1;

  c.translate(lift * 7, -lift * 12);
  c.rotate(TILT);
  c.lineJoin = 'round';
  c.lineCap = 'round';
  const w = st.lineWidth;

  part(c, p.sleeve, st.sleeve, st.line, w);
  part(c, p.sleeveTrim, st.sleeveShade, null, 0);
  part(c, p.forearm, st.skin, st.line, w);
  part(c, p.cuff, st.cuff, st.line, w);
  part(c, p.palm, st.skin, st.line, w);
  part(c, p.curl3, st.shade, st.line, w);
  part(c, p.curl2, st.shade, st.line, w);
  part(c, p.curl1, st.shade, st.line, w);

  part(c, p.barrel, '#f5f6f8', '#1b2030', 1.6);
  c.fillStyle = cursor.color;
  c.fillRect(-9, -104, 18, 28);
  c.fillRect(-9, -148, 18, 10);
  part(c, p.collar, '#d9dce3', '#1b2030', 1.4);
  part(c, p.nib, cursor.color, '#1b2030', 1.2);

  part(c, p.index, st.skin, st.line, w);
  part(c, p.thumb, st.skin, st.line, w);
  c.restore();
}

/**
 * Cursor drawer registered under "fountain-hand" (Artist Portrait fountain pen + optional hand).
 * Inspired by a classic white sketching fountain pen with stainless steel nib.
 */
export function drawFountainCursor(c, pos, cursor) {
  const st = HAND_STYLES[cursor.style] || HAND_STYLES.skin;
  const p = paths();
  const k = cursor.scale || 1;
  const lift = pos.down ? 0 : 1;
  const ink = pos.color || cursor.color || '#1c2028';
  const showHand = !cursor.penOnly;

  c.save();
  // Anchored paper shadow
  c.translate(pos.x, pos.y);
  c.scale(k, k);
  c.globalAlpha = pos.down ? 0.16 : 0.06;
  c.fillStyle = '#000';
  c.beginPath();
  c.ellipse(7 + lift * 4, 3 + lift * 2, pos.down ? 12 : 16, pos.down ? 3.5 : 5, 0.2, 0, Math.PI * 2);
  c.fill();
  c.globalAlpha = 1;

  // Lift pen slightly when gliding between strokes
  c.translate(lift * 5, -lift * 9);
  c.rotate(FOUNTAIN_TILT);
  c.lineJoin = 'round';
  c.lineCap = 'round';
  const w = st.lineWidth;

  if (showHand) {
    part(c, p.sleeve, st.sleeve, st.line, w);
    part(c, p.sleeveTrim, st.sleeveShade, null, 0);
    part(c, p.forearm, st.skin, st.line, w);
    part(c, p.cuff, st.cuff, st.line, w);
    part(c, p.palm, st.skin, st.line, w);
    part(c, p.curl3, st.shade, st.line, w);
    part(c, p.curl2, st.shade, st.line, w);
    part(c, p.curl1, st.shade, st.line, w);
  }

  // Modern white Lamy-style fountain pen body, ink window, dark ergonomic grip & steel nib
  const bodyColor = cursor.bodyColor || '#f7f8fa';
  part(c, p.fpBody, bodyColor, '#262b36', 1.35);
  part(c, p.fpHighlight, 'rgba(255,255,255,0.72)', null, 0);
  part(c, p.fpWindow, '#2b303c', null, 0);
  part(c, p.fpRing, '#cfd4de', '#262b36', 1.1);
  part(c, p.fpGrip, '#2a2e38', '#15181f', 1.2);
  part(c, p.fpNib, '#d8dde6', '#2b303c', 1.1);

  // Fountain pen nib slit + breather hole + live ink tip dot
  c.strokeStyle = '#333a47';
  c.lineWidth = 0.85;
  c.beginPath();
  c.moveTo(0, -1.5);
  c.lineTo(0, -13);
  c.stroke();
  c.fillStyle = ink;
  c.beginPath();
  c.arc(0, -13.5, 1.3, 0, Math.PI * 2);
  c.fill();
  c.beginPath();
  c.arc(0, -1.2, 1.1, 0, Math.PI * 2);
  c.fill();

  if (showHand) {
    part(c, p.index, st.skin, st.line, w);
    part(c, p.thumb, st.skin, st.line, w);
  }
  c.restore();
}

/**
 * Cursor drawer registered under "brush" (live studio paintbrush for Painter mode).
 * The bristle tip dips dynamically into the current stroke's colour and subtly scales with brush size.
 */
export function drawBrushCursor(c, pos, cursor) {
  const p = paths();
  const baseScale = cursor.scale || 1;
  const strokeW = pos.width || 18;
  // Subtle size response between broad underpainting brush and fine detail liner
  const tipScale = Math.max(0.75, Math.min(1.45, Math.sqrt(strokeW / 18)));
  const lift = pos.down ? 0 : 1;
  const paint = pos.color || cursor.color || '#c4185f';

  c.save();
  c.translate(pos.x, pos.y);
  c.scale(baseScale, baseScale);

  // Soft cast shadow on canvas
  c.globalAlpha = pos.down ? 0.2 : 0.08;
  c.fillStyle = '#000';
  c.beginPath();
  c.ellipse(6 + lift * 4, 4 + lift * 2, pos.down ? 10 * tipScale : 14, pos.down ? 3.5 : 5, 0.25, 0, Math.PI * 2);
  c.fill();
  c.globalAlpha = 1;

  c.translate(lift * 4, -lift * 8);
  c.rotate(BRUSH_TILT);
  c.lineJoin = 'round';
  c.lineCap = 'round';

  // Dark walnut artist brush handle & brass ferrule
  part(c, p.brHandle, '#5a3222', '#26140c', 1.2);
  part(c, p.brShine, 'rgba(255,220,190,0.28)', null, 0);
  part(c, p.brFerrule, '#d6b25e', '#614b1a', 1.1);
  // Ferrule crimp lines
  c.strokeStyle = 'rgba(97,75,26,0.55)';
  c.lineWidth = 0.9;
  c.beginPath();
  c.moveTo(-5.5, -34); c.lineTo(5.5, -34);
  c.moveTo(-5.4, -42); c.lineTo(5.4, -42);
  c.stroke();

  // Bristle tuft scaled softly with active brush size + dipped live paint tip
  c.save();
  c.scale(tipScale, 1);
  part(c, p.brTip, '#e8dcc8', '#5e503c', 1);
  part(c, p.brPaint, paint, null, 0);
  // Subtle bristle lines
  c.strokeStyle = 'rgba(0,0,0,0.18)';
  c.lineWidth = 0.7;
  c.beginPath();
  c.moveTo(-2.5, -23); c.lineTo(-1.2, -5);
  c.moveTo(0, -23); c.lineTo(0, -2);
  c.moveTo(2.5, -23); c.lineTo(1.2, -5);
  c.stroke();
  c.restore();

  c.restore();
}
