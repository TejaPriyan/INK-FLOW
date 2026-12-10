/**
 * Exporter registry (Upgraded):
 *   - PNG: 1x/2x/3x, Finished or Current frame, Normal or Transparent background, Download or Copy to clipboard
 *   - SVG: Sketch, One-Line, String Art, and Painter; Static, Animated, or Plotter/Laser-ready; Transparent bg
 *   - GIF: Web Worker powered, Loop/Once, Pen toggle, Bayer dithering on Painter/Whiteboard
 *   - Video: 720p/1080p, Original / 1:1 / 9:16 Reels / 16:9 framing, Format, Pen toggle, live describe()
 *   - String Art Maker Pack: Nail List PDF (A4/US Letter + thread length), 1:1 Drilling Template PDF, CSV, and TXT
 *
 * Exporters can return either a string toast message or `{ message, blob, filename }` so App can
 * attach a Safari-safe "Save again" or mobile "Share" button on the success toast.
 */
import { renderPNG, exportSize } from './png.js';
import { recordVideo, videoSupport, frameSize } from './video.js';
import { downloadBlob, copyPngBlob, fileStem, formatBytes } from './download.js';
import { buildNailCsv, buildNailText, estimateThreadMeters } from './nailList.js';
import { buildNailPdf, buildNailTemplatePdf, PAPER_SIZES } from './pdf.js';
import { buildSvg, countPaths } from './svg.js';
import { renderGif, gifSize, gifFrameCount } from './gif.js';
import { CancelledError, nextTick } from '../core/job.js';

const png = {
  id: 'png',
  label: 'PNG image',
  hint: 'Rendered fresh at full sharpness. Transparent removes the paper background for stickers and overlays.',
  icon: 'image',
  action: 'Download PNG',
  actionIcon: 'download',
  busyTitle: 'Rendering PNG',
  options: [
    {
      id: 'scale', label: 'Size', type: 'select', default: '1',
      options: [
        { value: '1', label: 'Standard (1×)' },
        { value: '2', label: 'Large (2×)' },
        { value: '3', label: 'Extra large (3×)' },
      ],
    },
    {
      id: 'frame', label: 'Frame', type: 'select', default: 'end',
      options: [
        { value: 'end', label: 'Finished drawing' },
        { value: 'current', label: 'Current timeline position' },
      ],
    },
    {
      id: 'background', label: 'Background', type: 'select', default: 'normal',
      options: [
        { value: 'normal', label: 'Include paper / canvas' },
        { value: 'transparent', label: 'Transparent (no background)' },
      ],
    },
    {
      id: 'destination', label: 'Output', type: 'select', default: 'download',
      options: [
        { value: 'download', label: 'Save PNG file' },
        { value: 'clipboard', label: 'Copy image to clipboard' },
      ],
    },
  ],
  describe: (drawing, values) => {
    const s = exportSize(drawing, Number(values.scale));
    return `${s.width} × ${s.height} px${values.background === 'transparent' ? ' · transparent' : ''}`;
  },
  async run(ctx, values) {
    ctx.progress(0.2, 'Rendering');
    const transparent = values.background === 'transparent';
    const time = values.frame === 'current' ? ctx.currentTime : null;
    const { blob, width, height } = await renderPNG(ctx.drawing, {
      scale: Number(values.scale),
      transparent,
      time,
      showPen: values.frame === 'current',
      signal: ctx.signal,
    });
    if (values.destination === 'clipboard') {
      await copyPngBlob(blob);
      return `Copied ${width} × ${height} PNG to the clipboard.`;
    }
    const filename = `${fileStem(ctx.modeId, ctx.imageName)}${transparent ? '-transparent' : ''}.png`;
    downloadBlob(blob, filename);
    return { message: `Saved a ${width} × ${height} PNG (${formatBytes(blob.size)}).`, blob, filename };
  },
};

const videoSupportInfo = videoSupport();
const video = {
  id: 'video',
  label: 'Video',
  hint: 'Records the drawing at native resolution, with optional square or vertical framing for Reels/Shorts.',
  icon: 'video',
  action: 'Record video',
  actionIcon: 'video',
  busyTitle: 'Recording video',
  available: () => videoSupportInfo.supported,
  unavailableReason: 'This browser cannot record canvas video.',
  options: [
    {
      id: 'resolution', label: 'Resolution', type: 'select', default: '720',
      options: [
        { value: '720', label: '720p' },
        { value: '1080', label: '1080p' },
      ],
    },
    {
      id: 'aspect', label: 'Framing', type: 'select', default: 'original',
      options: [
        { value: 'original', label: 'Original aspect' },
        { value: '1:1', label: 'Square (1:1)' },
        { value: '9:16', label: 'Vertical (9:16 Reels/Shorts)' },
        { value: '16:9', label: 'Widescreen (16:9)' },
      ],
    },
    {
      id: 'length', label: 'Length', type: 'select', default: 'natural',
      options: [
        { value: 'natural', label: 'Match the current speed' },
        { value: '10', label: 'Fixed: 10 seconds' },
        { value: '20', label: 'Fixed: 20 seconds' },
        { value: '30', label: 'Fixed: 30 seconds' },
      ],
    },
    {
      id: 'cursor', label: 'Pen / hand', type: 'select', default: 'show',
      options: [
        { value: 'show', label: 'Show pen / hand' },
        { value: 'hide', label: 'Hide cursor' },
      ],
    },
    {
      id: 'format', label: 'Format', type: 'select', default: 'auto',
      options: [
        { value: 'auto', label: videoSupportInfo.formats.length ? `Automatic (${videoSupportInfo.formats[0].label})` : 'Automatic' },
        ...videoSupportInfo.formats.map((f) => ({ value: f.id, label: f.label })),
      ],
    },
  ],
  describe: (drawing, values, extra) => {
    const s = frameSize(drawing, Number(values.resolution), values.aspect);
    const speed = (extra && extra.speed) || 1;
    const secs = values.length === 'natural' ? drawing.duration / 1000 / Math.max(0.05, speed) + 1.2 : Number(values.length);
    return `${s.width} × ${s.height} px · ~${secs.toFixed(1)} s`;
  },
  async run(ctx, values) {
    const seconds = values.length === 'natural' ? null : Number(values.length);
    const result = await recordVideo(ctx.drawing, {
      resolution: Number(values.resolution),
      aspect: values.aspect,
      seconds,
      speed: ctx.speed,
      format: values.format,
      showPen: values.cursor !== 'hide',
      signal: ctx.signal,
      onFrame: ctx.mirror,
      onProgress: (fraction, elapsed, total) => ctx.progress(fraction, `${elapsed.toFixed(1)} s of ${total.toFixed(1)} s`),
    });
    const filename = `${fileStem(ctx.modeId, ctx.imageName)}.${result.ext}`;
    downloadBlob(result.blob, filename);
    return {
      message: `Saved a ${result.width} × ${result.height} ${result.label} video (${formatBytes(result.blob.size)}).`,
      blob: result.blob,
      filename,
    };
  },
};

const svg = {
  id: 'svg',
  label: 'SVG vector',
  hint: 'Scalable vector paths for browsers, Figma, pen plotters (AxiDraw), and laser cutters.',
  icon: 'image',
  action: 'Download SVG',
  actionIcon: 'download',
  busyTitle: 'Building SVG',
  modes: ['sketch', 'portrait', 'oneline', 'string', 'painter'],
  options: [
    {
      id: 'animate', label: 'Style', type: 'select', default: 'static',
      options: [
        { value: 'static', label: 'Static drawing' },
        { value: 'animated', label: 'Draws itself (CSS animated)' },
        { value: 'plotter', label: 'Plotter / Laser ready (inline)' },
      ],
    },
    {
      id: 'background', label: 'Background', type: 'select', default: 'normal',
      options: [
        { value: 'normal', label: 'Include background' },
        { value: 'transparent', label: 'Transparent (paths only)' },
      ],
    },
  ],
  describe: (drawing) => `${countPaths(drawing).toLocaleString('en-US')} vector paths`,
  async run(ctx, values) {
    if (ctx.signal && ctx.signal.aborted) throw new CancelledError();
    ctx.progress(0.3, 'Writing paths');
    await nextTick(ctx.signal);
    const animate = values.animate === 'animated';
    const plotter = values.animate === 'plotter';
    const transparent = values.background === 'transparent' || plotter;
    const text = buildSvg(ctx.drawing, {
      animate,
      plotter,
      transparent,
      title: `InkFlow ${ctx.modeId} drawing of ${ctx.imageName}`,
    });
    if (ctx.signal && ctx.signal.aborted) throw new CancelledError();
    const blob = new Blob([text], { type: 'image/svg+xml' });
    const suffix = animate ? '-animated' : plotter ? '-plotter' : '';
    const filename = `${fileStem(ctx.modeId, ctx.imageName)}${suffix}.svg`;
    downloadBlob(blob, filename);
    return { message: `Saved ${animate ? 'a self-drawing' : plotter ? 'a plotter-ready' : 'an'} SVG (${formatBytes(blob.size)}).`, blob, filename };
  },
};

const gif = {
  id: 'gif',
  label: 'Animated GIF',
  hint: 'Encoded off the main thread with an adaptive palette, ideal for READMEs and chats.',
  icon: 'video',
  action: 'Create GIF',
  actionIcon: 'download',
  busyTitle: 'Creating GIF',
  options: [
    {
      id: 'width', label: 'Width', type: 'select', default: '480',
      options: [
        { value: '320', label: 'Small (320 px)' },
        { value: '480', label: 'Medium (480 px)' },
        { value: '640', label: 'Large (640 px)' },
      ],
    },
    {
      id: 'fps', label: 'Frame rate', type: 'select', default: '12',
      options: [
        { value: '10', label: '10 per second' },
        { value: '12', label: '12 per second' },
        { value: '15', label: '15 per second' },
      ],
    },
    {
      id: 'length', label: 'Length', type: 'select', default: '6',
      options: [
        { value: '4', label: '4 seconds' },
        { value: '6', label: '6 seconds' },
        { value: '8', label: '8 seconds' },
        { value: '12', label: '12 seconds' },
      ],
    },
    {
      id: 'loop', label: 'Playback', type: 'select', default: 'loop',
      options: [
        { value: 'loop', label: 'Loop forever' },
        { value: 'once', label: 'Play once' },
      ],
    },
  ],
  describe: (drawing, values) => {
    const size = gifSize(drawing, Number(values.width));
    return `${size.width} × ${size.height} px · ${gifFrameCount(Number(values.length), Number(values.fps))} frames`;
  },
  async run(ctx, values) {
    const result = await renderGif(ctx.drawing, {
      width: Number(values.width),
      fps: Number(values.fps),
      seconds: Number(values.length),
      loop: values.loop !== 'once',
      signal: ctx.signal,
      onFrame: ctx.mirror,
      onProgress: (fraction, detail) => ctx.progress(fraction, detail),
    });
    const filename = `${fileStem(ctx.modeId, ctx.imageName)}.gif`;
    downloadBlob(result.blob, filename);
    return {
      message: `Saved a ${result.width} × ${result.height} GIF (${result.frames} frames, ${formatBytes(result.blob.size)}).`,
      blob: result.blob,
      filename,
    };
  },
};

const nailPdf = {
  id: 'nail-pdf',
  label: 'Printable nail list (PDF)',
  hint: 'Numbered diagram, colour swatches, estimated thread length, and step-by-step winding order.',
  icon: 'file',
  action: 'Download PDF',
  actionIcon: 'download',
  busyTitle: 'Building the PDF',
  modes: ['string'],
  options: [
    {
      id: 'paper', label: 'Paper size', type: 'select', default: 'a4',
      options: Object.entries(PAPER_SIZES).map(([value, p]) => ({ value, label: p.label })),
    },
    {
      id: 'boardCm', label: 'Frame size', type: 'select', default: '40',
      options: [
        { value: '25', label: '25 cm (~10 in)' },
        { value: '30', label: '30 cm (~12 in)' },
        { value: '40', label: '40 cm (~16 in)' },
        { value: '50', label: '50 cm (~20 in)' },
        { value: '60', label: '60 cm (~24 in)' },
      ],
    },
  ],
  describe: (drawing, values) => {
    const meta = drawing.meta.string;
    if (!meta) return '';
    const est = estimateThreadMeters(meta, Number(values.boardCm));
    return `${meta.lines.toLocaleString('en-US')} lines · ~${Math.ceil(est.totalMeters)} m thread`;
  },
  async run(ctx, values) {
    if (ctx.signal && ctx.signal.aborted) throw new CancelledError();
    await nextTick(ctx.signal);
    const meta = ctx.drawing.meta.string;
    const blob = buildNailPdf(meta, { paper: values.paper, boardCm: Number(values.boardCm), imageName: ctx.imageName }).toBlob();
    const filename = `${fileStem(ctx.modeId, ctx.imageName)}-nails.pdf`;
    downloadBlob(blob, filename);
    return { message: `Saved the printable nail list (${formatBytes(blob.size)}).`, blob, filename };
  },
};

const nailTemplate = {
  id: 'nail-template',
  label: '1:1 Drilling template (PDF)',
  hint: 'Full-scale tiled nail guide with alignment crosshairs and a 5 cm scale bar — tape and hammer straight through.',
  icon: 'file',
  action: 'Download 1:1 template',
  actionIcon: 'download',
  busyTitle: 'Building 1:1 template',
  modes: ['string'],
  options: [
    {
      id: 'boardCm', label: 'Real frame diameter / side', type: 'select', default: '30',
      options: [
        { value: '25', label: '25 cm (~10 in)' },
        { value: '30', label: '30 cm (~12 in)' },
        { value: '40', label: '40 cm (~16 in)' },
        { value: '50', label: '50 cm (~20 in)' },
        { value: '60', label: '60 cm (~24 in)' },
      ],
    },
    {
      id: 'paper', label: 'Paper size', type: 'select', default: 'a4',
      options: Object.entries(PAPER_SIZES).map(([value, p]) => ({ value, label: p.label })),
    },
  ],
  describe: (drawing, values) => {
    const meta = drawing.meta.string;
    if (!meta) return '';
    const sz = PAPER_SIZES[values.paper] || PAPER_SIZES.a4;
    const totalPt = Number(values.boardCm) * (72 / 2.54) + 56;
    const cols = Math.max(1, Math.ceil(totalPt / (sz.width - 72)));
    const rows = Math.max(1, Math.ceil(totalPt / (sz.height - 72)));
    return `${cols * rows} tiled sheet${cols * rows === 1 ? '' : 's'} (${cols}×${rows})`;
  },
  async run(ctx, values) {
    if (ctx.signal && ctx.signal.aborted) throw new CancelledError();
    await nextTick(ctx.signal);
    const meta = ctx.drawing.meta.string;
    const blob = buildNailTemplatePdf(meta, { boardCm: Number(values.boardCm), paper: values.paper }).toBlob();
    const filename = `${fileStem(ctx.modeId, ctx.imageName)}-template-${values.boardCm}cm.pdf`;
    downloadBlob(blob, filename);
    return { message: `Saved the 1:1 drilling template (${formatBytes(blob.size)}).`, blob, filename };
  },
};

const nailCsv = {
  id: 'nail-csv',
  label: 'Nail list (CSV)',
  hint: 'Every line of thread as a row: which nail to which nail. Opens in any spreadsheet.',
  icon: 'list',
  action: 'Download CSV',
  actionIcon: 'download',
  busyTitle: 'Building the nail list',
  modes: ['string'],
  options: [],
  describe: (drawing) => {
    const meta = drawing.meta.string;
    return meta ? `${meta.lines.toLocaleString('en-US')} rows` : '';
  },
  async run(ctx) {
    if (ctx.signal && ctx.signal.aborted) throw new CancelledError();
    const meta = ctx.drawing.meta.string;
    const blob = new Blob([buildNailCsv(meta)], { type: 'text/csv' });
    const filename = `${fileStem(ctx.modeId, ctx.imageName)}-nails.csv`;
    downloadBlob(blob, filename);
    return { message: `Saved the order of ${meta.lines.toLocaleString('en-US')} lines as CSV.`, blob, filename };
  },
};

const nailTxt = {
  id: 'nail-txt',
  label: 'Nail list (Plain text)',
  hint: 'Compact plain-text winding list with thread length estimate — easy to read on a phone.',
  icon: 'list',
  action: 'Download TXT',
  actionIcon: 'download',
  busyTitle: 'Building text list',
  modes: ['string'],
  options: [],
  async run(ctx) {
    if (ctx.signal && ctx.signal.aborted) throw new CancelledError();
    const meta = ctx.drawing.meta.string;
    const blob = new Blob([buildNailText(meta)], { type: 'text/plain;charset=utf-8' });
    const filename = `${fileStem(ctx.modeId, ctx.imageName)}-nails.txt`;
    downloadBlob(blob, filename);
    return { message: `Saved the plain-text nail list (${formatBytes(blob.size)}).`, blob, filename };
  },
};

export const exporters = [png, svg, gif, video, nailPdf, nailTemplate, nailCsv, nailTxt];
