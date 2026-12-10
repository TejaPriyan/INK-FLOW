/**
 * Four sample images drawn entirely in code (no files, no copyright questions).
 * Each one is chosen to show off a different strength: faces and hair, bold geometry,
 * layered depth, and fine radial detail.
 */
import { mulberry32 } from './noise.js';

function canvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return { c, g: c.getContext('2d') };
}

function linear(g, x0, y0, x1, y1, stops) {
  const grad = g.createLinearGradient(x0, y0, x1, y1);
  stops.forEach(([o, col]) => grad.addColorStop(o, col));
  return grad;
}

function radial(g, x, y, r0, r1, stops) {
  const grad = g.createRadialGradient(x, y, r0, x, y, r1);
  stops.forEach(([o, col]) => grad.addColorStop(o, col));
  return grad;
}

function ellipse(g, x, y, rx, ry, fill, stroke, lw = 0) {
  g.beginPath();
  g.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
  if (fill) { g.fillStyle = fill; g.fill(); }
  if (stroke) { g.lineWidth = lw; g.strokeStyle = stroke; g.stroke(); }
}

// ------------------------------------------------------------------ portrait

function portrait() {
  const { c, g } = canvas(900, 1100);
  g.fillStyle = radial(g, 450, 480, 40, 760, [[0, '#cfe6df'], [1, '#6f9d98']]);
  g.fillRect(0, 0, 900, 1100);

  // hair behind the head
  g.fillStyle = linear(g, 0, 140, 0, 780, [[0, '#6b3a24'], [1, '#2e1710']]);
  g.beginPath();
  g.moveTo(235, 480);
  g.bezierCurveTo(180, 240, 330, 130, 450, 130);
  g.bezierCurveTo(580, 130, 730, 240, 665, 480);
  g.bezierCurveTo(650, 580, 700, 700, 650, 790);
  g.lineTo(560, 720);
  g.lineTo(340, 720);
  g.lineTo(250, 790);
  g.bezierCurveTo(200, 700, 250, 580, 235, 480);
  g.fill();

  // jacket and shirt
  g.fillStyle = linear(g, 0, 790, 0, 1100, [[0, '#2b3b63'], [1, '#18223d']]);
  g.beginPath();
  g.moveTo(30, 1100);
  g.bezierCurveTo(50, 900, 190, 840, 330, 800);
  g.lineTo(570, 800);
  g.bezierCurveTo(710, 840, 850, 900, 870, 1100);
  g.closePath();
  g.fill();
  g.fillStyle = '#f3f1ec';
  g.beginPath();
  g.moveTo(372, 800); g.lineTo(450, 960); g.lineTo(528, 800);
  g.closePath();
  g.fill();
  g.strokeStyle = '#0f1730';
  g.lineWidth = 6;
  g.beginPath();
  g.moveTo(330, 800); g.lineTo(440, 1000); g.lineTo(400, 1100);
  g.moveTo(570, 800); g.lineTo(460, 1000); g.lineTo(500, 1100);
  g.stroke();

  // neck with a soft shadow under the chin
  g.fillStyle = linear(g, 0, 640, 0, 830, [[0, '#d99a76'], [1, '#c98860']]);
  g.beginPath();
  g.moveTo(385, 640); g.lineTo(385, 800);
  g.bezierCurveTo(420, 850, 480, 850, 515, 800);
  g.lineTo(515, 640);
  g.closePath();
  g.fill();
  g.fillStyle = 'rgba(70,30,15,0.28)';
  g.beginPath();
  g.ellipse(450, 735, 120, 36, 0, 0, Math.PI * 2);
  g.fill();

  // ears
  ellipse(g, 262, 490, 24, 40, '#dca07a', '#a86a48', 3);
  ellipse(g, 638, 490, 24, 40, '#d09670', '#a86a48', 3);
  ellipse(g, 262, 540, 9, 9, null, '#e6b94d', 5);

  // face
  const face = new Path2D();
  face.moveTo(260, 430);
  face.bezierCurveTo(260, 250, 640, 250, 640, 430);
  face.bezierCurveTo(640, 560, 590, 700, 450, 726);
  face.bezierCurveTo(310, 700, 260, 560, 260, 430);
  g.fillStyle = radial(g, 410, 430, 30, 330, [[0, '#f6d0b0'], [1, '#e0a07a']]);
  g.fill(face);
  g.save();
  g.clip(face);
  g.fillStyle = linear(g, 260, 0, 640, 0, [[0, 'rgba(110,50,25,0)'], [0.55, 'rgba(110,50,25,0.04)'], [1, 'rgba(110,50,25,0.34)']]);
  g.fillRect(250, 240, 400, 500);
  ellipse(g, 350, 575, 46, 30, 'rgba(232,110,110,0.22)');
  ellipse(g, 550, 575, 46, 30, 'rgba(232,110,110,0.22)');
  g.restore();
  g.lineWidth = 4;
  g.strokeStyle = '#a86a48';
  g.stroke(face);

  // fringe
  g.fillStyle = linear(g, 0, 190, 0, 430, [[0, '#7a432a'], [1, '#4a2616']]);
  g.beginPath();
  g.moveTo(256, 430);
  g.bezierCurveTo(262, 270, 400, 190, 530, 224);
  g.bezierCurveTo(610, 246, 648, 330, 644, 430);
  g.bezierCurveTo(612, 350, 540, 302, 450, 304);
  g.bezierCurveTo(370, 304, 296, 344, 256, 430);
  g.fill();
  g.lineCap = 'round';
  g.strokeStyle = 'rgba(214,150,100,0.5)';
  g.lineWidth = 5;
  [[300, 300, 440, 214], [340, 330, 500, 232], [420, 300, 580, 262]].forEach(([x0, y0, x1, y1]) => {
    g.beginPath(); g.moveTo(x0, y0); g.quadraticCurveTo((x0 + x1) / 2, Math.min(y0, y1) - 30, x1, y1); g.stroke();
  });

  // brows, eyes
  g.strokeStyle = '#3a2016';
  g.lineWidth = 11;
  g.beginPath(); g.moveTo(322, 438); g.quadraticCurveTo(372, 408, 430, 428); g.stroke();
  g.beginPath(); g.moveTo(470, 428); g.quadraticCurveTo(528, 408, 578, 438); g.stroke();
  [[376, 478], [524, 478]].forEach(([x, y]) => {
    g.fillStyle = '#fbf8f3';
    g.beginPath();
    g.moveTo(x - 50, y); g.quadraticCurveTo(x, y - 36, x + 50, y); g.quadraticCurveTo(x, y + 30, x - 50, y);
    g.fill();
    g.save();
    g.clip();
    ellipse(g, x, y - 2, 21, 21, radial(g, x, y - 2, 3, 21, [[0, '#6aa889'], [1, '#2f5e49']]));
    ellipse(g, x, y - 2, 9, 9, '#10110f');
    ellipse(g, x - 7, y - 9, 4.5, 4.5, '#ffffff');
    g.restore();
    g.strokeStyle = '#2a1710';
    g.lineWidth = 5;
    g.beginPath();
    g.moveTo(x - 52, y + 2); g.quadraticCurveTo(x, y - 40, x + 52, y + 2);
    g.stroke();
    g.lineWidth = 2.5;
    g.strokeStyle = 'rgba(120,60,40,0.55)';
    g.beginPath(); g.moveTo(x - 44, y + 8); g.quadraticCurveTo(x, y + 36, x + 44, y + 8); g.stroke();
  });

  // nose
  g.strokeStyle = 'rgba(150,84,56,0.65)';
  g.lineWidth = 4;
  g.beginPath(); g.moveTo(446, 500); g.quadraticCurveTo(430, 560, 424, 590); g.stroke();
  g.beginPath(); g.moveTo(410, 600); g.quadraticCurveTo(450, 624, 490, 600); g.stroke();
  g.fillStyle = 'rgba(120,60,40,0.18)';
  g.beginPath(); g.moveTo(454, 505); g.lineTo(486, 596); g.lineTo(446, 596); g.closePath(); g.fill();

  // mouth
  g.fillStyle = '#b74a43';
  g.beginPath();
  g.moveTo(380, 654); g.quadraticCurveTo(420, 632, 450, 646); g.quadraticCurveTo(480, 632, 520, 654);
  g.quadraticCurveTo(450, 706, 380, 654);
  g.fill();
  g.strokeStyle = '#6e211e';
  g.lineWidth = 4;
  g.beginPath(); g.moveTo(380, 654); g.quadraticCurveTo(450, 672, 520, 654); g.stroke();
  g.fillStyle = 'rgba(255,255,255,0.35)';
  g.beginPath(); g.ellipse(450, 681, 28, 6, 0, 0, Math.PI * 2); g.fill();
  return c;
}

// --------------------------------------------------------------------- badge

function badge() {
  const S = 1000;
  const { c, g } = canvas(S, S);
  g.fillStyle = '#fbf7ef';
  g.fillRect(0, 0, S, S);
  const cx = 500;
  const cy = 500;
  g.save();
  g.beginPath();
  g.arc(cx, cy, 430, 0, Math.PI * 2);
  g.clip();
  g.fillStyle = linear(g, 0, 70, 0, 930, [[0, '#2b1055'], [0.45, '#c93a8a'], [0.72, '#ff9a4d'], [0.73, '#1a0b38'], [1, '#2a1160']]);
  g.fillRect(0, 0, S, S);

  // striped sun
  const sun = canvas(S, S);
  sun.g.fillStyle = linear(sun.g, 0, 250, 0, 650, [[0, '#fff3a8'], [1, '#ff6f61']]);
  sun.g.beginPath();
  sun.g.arc(cx, 460, 215, 0, Math.PI * 2);
  sun.g.fill();
  sun.g.globalCompositeOperation = 'destination-out';
  [[510, 12], [548, 17], [590, 23], [636, 30]].forEach(([y, h]) => sun.g.fillRect(0, y, S, h));
  g.drawImage(sun.c, 0, 0);
  sun.c.width = 0;
  sun.c.height = 0;

  // mountains
  g.fillStyle = '#1a0b38';
  g.beginPath();
  g.moveTo(60, 720); g.lineTo(220, 560); g.lineTo(310, 640); g.lineTo(450, 500);
  g.lineTo(580, 650); g.lineTo(700, 560); g.lineTo(940, 720);
  g.closePath();
  g.fill();
  g.strokeStyle = '#ff7ac6';
  g.lineWidth = 5;
  g.lineJoin = 'round';
  g.beginPath();
  g.moveTo(60, 720); g.lineTo(220, 560); g.lineTo(310, 640); g.lineTo(450, 500);
  g.lineTo(580, 650); g.lineTo(700, 560); g.lineTo(940, 720);
  g.stroke();

  // perspective grid
  g.strokeStyle = '#ff5fb7';
  g.lineWidth = 4;
  g.beginPath();
  for (let i = -8; i <= 8; i++) {
    g.moveTo(cx + i * 28, 722);
    g.lineTo(cx + i * 150, 940);
  }
  for (let k = 0; k < 6; k++) {
    const y = 722 + Math.pow(k / 5, 1.8) * 210 + 8;
    g.moveTo(40, y);
    g.lineTo(960, y);
  }
  g.stroke();
  g.restore();

  // rings and wordmark
  g.lineWidth = 22;
  g.strokeStyle = '#1b1340';
  g.beginPath(); g.arc(cx, cy, 441, 0, Math.PI * 2); g.stroke();
  g.lineWidth = 6;
  g.strokeStyle = '#1b1340';
  g.beginPath(); g.arc(cx, cy, 470, 0, Math.PI * 2); g.stroke();
  g.fillStyle = '#1b1340';
  g.fillRect(280, 818, 440, 96);
  g.fillStyle = '#fbf7ef';
  g.font = '900 78px "Arial Black", Impact, "Helvetica Neue", sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText('INKFLOW', cx, 868);
  return c;
}

// ----------------------------------------------------------------- landscape

function landscape() {
  const W = 1400;
  const H = 933;
  const { c, g } = canvas(W, H);
  g.fillStyle = linear(g, 0, 0, 0, 520, [[0, '#f4a96b'], [0.45, '#f7d29a'], [1, '#bfe1ea']]);
  g.fillRect(0, 0, W, H);
  g.fillStyle = radial(g, 930, 330, 10, 170, [[0, 'rgba(255,255,230,1)'], [0.35, 'rgba(255,238,170,0.9)'], [1, 'rgba(255,220,140,0)']]);
  g.fillRect(700, 100, 460, 460);
  ellipse(g, 930, 330, 52, 52, '#fffbe6');

  const rand = mulberry32(11);
  const makeRidgePts = (baseY, amp, rough) => {
    const pts = [];
    for (let x = 0; x <= W; x += 28) {
      const peak = Math.sin(x * 0.0045 + baseY) * amp + Math.sin(x * 0.013 + baseY * 2) * amp * 0.45;
      pts.push([x, baseY - Math.abs(peak) - rand() * rough]);
    }
    return pts;
  };
  const drawRidge = (pts, baseY, amp, fill, snow) => {
    g.fillStyle = fill;
    g.beginPath();
    g.moveTo(0, 560);
    pts.forEach(([x, y]) => g.lineTo(x, y));
    g.lineTo(W, 560);
    g.closePath();
    g.fill();
    if (snow) {
      g.fillStyle = 'rgba(255,255,255,0.88)';
      pts.forEach(([x, y], i) => {
        if (i % 3 || y > baseY - amp * 0.9) return;
        g.beginPath();
        g.moveTo(x - 22, y + 30); g.lineTo(x, y); g.lineTo(x + 22, y + 32); g.lineTo(x + 6, y + 22); g.lineTo(x - 8, y + 36);
        g.closePath();
        g.fill();
      });
    }
  };
  drawRidge(makeRidgePts(380, 190, 10), 380, 190, '#8aa2c4', true);
  const midRidge = makeRidgePts(450, 140, 14);
  drawRidge(midRidge, 450, 140, '#5f7fa8', true);
  drawRidge(makeRidgePts(520, 100, 18), 520, 100, '#34567f', false);

  // lake with matching reflection of the middle mountain ridge
  g.fillStyle = linear(g, 0, 540, 0, H, [[0, '#6fa3c1'], [1, '#1f4a69']]);
  g.fillRect(0, 540, W, H - 540);
  g.save();
  g.beginPath();
  g.rect(0, 540, W, H - 540);
  g.clip();
  g.globalAlpha = 0.45;
  g.translate(0, 1080);
  g.scale(1, -1);
  drawRidge(midRidge, 450, 140, '#f0c48f', false);
  g.restore();
  g.strokeStyle = 'rgba(255,255,255,0.45)';
  g.lineWidth = 3;
  g.lineCap = 'round';
  for (let i = 0; i < 46; i++) {
    const x = rand() * W;
    const y = 580 + rand() * 330;
    const l = 24 + rand() * 90 * (0.4 + (y - 540) / 400);
    g.beginPath(); g.moveTo(x, y); g.lineTo(x + l, y); g.stroke();
  }

  // foreground shore and pines
  g.fillStyle = '#10261f';
  g.beginPath();
  g.moveTo(0, 790); g.bezierCurveTo(260, 720, 420, 800, 640, 850);
  g.bezierCurveTo(820, 890, 1000, 930, 1100, H); g.lineTo(0, H);
  g.closePath();
  g.fill();
  const pine = (x, y, s, col) => {
    g.fillStyle = col;
    for (let k = 0; k < 4; k++) {
      const w = (70 - k * 12) * s;
      const top = y - (k + 1) * 56 * s;
      g.beginPath();
      g.moveTo(x, top - 34 * s); g.lineTo(x + w / 2, top + 36 * s); g.lineTo(x - w / 2, top + 36 * s);
      g.closePath();
      g.fill();
    }
    g.fillRect(x - 6 * s, y - 20 * s, 12 * s, 40 * s);
  };
  pine(120, 800, 1.5, '#0c1f19');
  pine(230, 780, 1.1, '#133226');
  pine(60, 840, 1.9, '#08140f');
  pine(1260, 760, 1.2, '#133226');
  pine(1340, 800, 1.7, '#0c1f19');
  g.strokeStyle = '#2b2b3a';
  g.lineWidth = 3;
  [[620, 210], [660, 190], [700, 226]].forEach(([x, y]) => {
    g.beginPath(); g.moveTo(x - 16, y); g.quadraticCurveTo(x - 6, y - 12, x, y); g.quadraticCurveTo(x + 6, y - 12, x + 16, y); g.stroke();
  });
  return c;
}

// --------------------------------------------------------------------- bloom

function bloom() {
  const S = 1000;
  const { c, g } = canvas(S, S);
  g.fillStyle = radial(g, 500, 440, 40, 760, [[0, '#fbf5e4'], [1, '#e1d3b6']]);
  g.fillRect(0, 0, S, S);
  const cx = 500;
  const cy = 420;

  // stem and leaves
  g.strokeStyle = '#3f7a43';
  g.lineWidth = 22;
  g.lineCap = 'round';
  g.beginPath(); g.moveTo(cx, cy + 190); g.bezierCurveTo(cx - 20, 720, cx + 30, 850, cx - 10, 990); g.stroke();
  [[-1, 700], [1, 800]].forEach(([dir, y]) => {
    g.fillStyle = linear(g, cx, y - 100, cx + dir * 240, y, [[0, '#4d9a50'], [1, '#2c6330']]);
    g.beginPath();
    g.moveTo(cx - 6, y + 20);
    g.bezierCurveTo(cx + dir * 80, y - 150, cx + dir * 220, y - 120, cx + dir * 270, y - 40);
    g.bezierCurveTo(cx + dir * 200, y + 50, cx + dir * 80, y + 70, cx - 6, y + 20);
    g.fill();
    g.strokeStyle = '#255429';
    g.lineWidth = 3;
    g.beginPath(); g.moveTo(cx - 6, y + 20); g.quadraticCurveTo(cx + dir * 140, y - 60, cx + dir * 250, y - 40); g.stroke();
  });

  // petals: two rings, back ring darker
  const petals = (count, len, wid, rot, c0, c1) => {
    for (let i = 0; i < count; i++) {
      const a = rot + (i / count) * Math.PI * 2;
      g.save();
      g.translate(cx, cy);
      g.rotate(a);
      g.fillStyle = linear(g, 0, 90, 0, len, [[0, c0], [1, c1]]);
      g.strokeStyle = '#7a3e0b';
      g.lineWidth = 4;
      g.beginPath();
      g.moveTo(0, 90);
      g.bezierCurveTo(wid, 130, wid * 0.9, len - 50, 0, len);
      g.bezierCurveTo(-wid * 0.9, len - 50, -wid, 130, 0, 90);
      g.fill();
      g.stroke();
      g.strokeStyle = 'rgba(122,62,11,0.45)';
      g.lineWidth = 2;
      g.beginPath(); g.moveTo(0, 110); g.lineTo(0, len - 24); g.stroke();
      g.restore();
    }
  };
  petals(18, 330, 38, 0.1, '#f0a41c', '#ffd24d');
  petals(18, 300, 42, 0.1 + Math.PI / 18, '#f7b92a', '#ffe27a');

  // seed head: golden-angle spiral
  ellipse(g, cx, cy, 128, 128, '#4a2a10', '#2a1507', 6);
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 1; i < 380; i++) {
    const r = 6.2 * Math.sqrt(i);
    const a = i * golden;
    const size = 3.2 + i * 0.012;
    ellipse(g, cx + Math.cos(a) * r, cy + Math.sin(a) * r, size, size, i % 3 ? '#8a5a2a' : '#c98f45', '#1f1004', 1.2);
  }
  return c;
}

/** Sample catalogue. `create()` returns a fresh canvas every call. */
export const SAMPLES = [
  { id: 'portrait', label: 'Portrait', create: portrait },
  { id: 'badge', label: 'Badge', create: badge },
  { id: 'landscape', label: 'Lake', create: landscape },
  { id: 'bloom', label: 'Bloom', create: bloom },
];

export function createSample(id) {
  const sample = SAMPLES.find((s) => s.id === id) || SAMPLES[0];
  return { canvas: sample.create(), name: sample.label.toLowerCase() };
}

/** Square-cropped thumbnail canvas for the sidebar (reuses `existingCanvas` when provided). */
export function sampleThumbnail(id, size = 112, existingCanvas = null) {
  const src = existingCanvas || createSample(id).canvas;
  const { c, g } = canvas(size, size);
  const side = Math.min(src.width, src.height);
  g.imageSmoothingQuality = 'high';
  g.drawImage(src, (src.width - side) / 2, (src.height - side) / 2, side, side, 0, 0, size, size);
  if (!existingCanvas) {
    src.width = 0;
    src.height = 0;
  }
  return c;
}
