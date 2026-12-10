/**
 * Image loading. Everything that enters the app (file picker, drag and drop, clipboard,
 * webcam, built-in samples) ends up as the same "InkFlow image" object:
 *
 *   { id, name, width, height, canvas, getImageData(), release() }
 *
 * Uploads are decoded, validated, resized to at most MAX_DIMENSION on the long side
 * (aspect ratio preserved) and flattened onto an opaque background in-place without
 * leaking intermediate WebKit canvases or ImageBitmaps.
 */

export const MAX_DIMENSION = 1600;
const MAX_FILE_BYTES = 60 * 1024 * 1024;
const MAX_SOURCE_PIXELS = 120e6;
const IMAGE_EXTENSIONS = /\.(jpe?g|png|webp|gif|bmp|avif|svg|ico|tiff?)$/i;

/** Error with a machine-readable code: 'unsupported' | 'too-large' | 'empty' | 'decode'. */
export class ImageLoadError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ImageLoadError';
    this.code = code;
  }
}

let nextImageId = 1;

/** Fit w*h inside max*max without ever upscaling. */
export function fitWithin(w, h, max = MAX_DIMENSION) {
  const safeW = Math.max(1, w || 1);
  const safeH = Math.max(1, h || 1);
  const k = Math.min(1, max / Math.max(safeW, safeH));
  return { width: Math.max(1, Math.round(safeW * k)), height: Math.max(1, Math.round(safeH * k)) };
}

/**
 * Size of the vector drawing space for an image: the long side is clamped to 1000-1600
 * "design pixels", and both sides are strictly >= 1.
 */
export function drawingSize(w, h) {
  const safeW = Math.max(1, w || 1);
  const safeH = Math.max(1, h || 1);
  const long = Math.max(safeW, safeH);
  const target = Math.min(MAX_DIMENSION, Math.max(1000, long));
  const k = target / long;
  return { width: Math.max(1, Math.round(safeW * k)), height: Math.max(1, Math.round(safeH * k)) };
}

function newCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

/** Release backing-store memory on temporary canvases (critical on iOS/Safari WebKit). */
function releaseCanvas(c) {
  if (!c) return;
  c.width = 0;
  c.height = 0;
}

/** Draw `source` into a fresh canvas of the given size with good smoothing. */
function drawScaled(source, w, h) {
  const c = newCanvas(w, h);
  const ctx = c.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, w, h);
  return c;
}

/** Downscale in halving steps while immediately freeing intermediate canvases. */
function scaleHighQuality(source, sw, sh, tw, th) {
  let cur = source;
  let cw = sw;
  let ch = sh;
  while (cw > tw * 2 || ch > th * 2) {
    const nw = Math.max(tw, Math.ceil(cw / 2));
    const nh = Math.max(th, Math.ceil(ch / 2));
    const next = drawScaled(cur, nw, nh);
    if (cur !== source) releaseCanvas(cur);
    cur = next;
    cw = nw;
    ch = nh;
  }
  const finalCanvas = drawScaled(cur, tw, th);
  if (cur !== source) releaseCanvas(cur);
  return finalCanvas;
}

/**
 * Composite transparent pixels onto an opaque background IN-PLACE on `imageData`,
 * avoiding a second canvas allocation and eliminating a redundant GPU->CPU readback.
 */
function flattenTransparency(canvas) {
  const ctx = canvas.getContext('2d');
  const { width, height } = canvas;
  const imageData = ctx.getImageData(0, 0, width, height);
  const data = imageData.data;
  let transparent = 0;
  let lumaSum = 0;
  let opaque = 0;
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3];
    if (a < 250) transparent++;
    if (a > 200) {
      lumaSum += 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
      opaque++;
    }
  }
  if (transparent === 0) return { canvas, imageData };
  const darkBg = opaque > 0 && lumaSum / opaque > 190 && transparent > data.length / 16;
  const bgR = darkBg ? 0x1b : 0xff;
  const bgG = darkBg ? 0x1e : 0xff;
  const bgB = darkBg ? 0x2b : 0xff;
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3];
    if (a === 255) continue;
    const f = a / 255;
    const inv = 1 - f;
    data[i] = Math.round(data[i] * f + bgR * inv);
    data[i + 1] = Math.round(data[i + 1] * f + bgG * inv);
    data[i + 2] = Math.round(data[i + 2] * f + bgB * inv);
    data[i + 3] = 255;
  }
  ctx.putImageData(imageData, 0, 0);
  return { canvas, imageData };
}

/** Wrap a ready canvas into the app's image object. */
export function imageFromCanvas(canvas, name = 'image', imageData = null) {
  let cached = imageData;
  return {
    id: nextImageId++,
    name,
    width: canvas.width,
    height: canvas.height,
    canvas,
    /** Pixel data, read once and cached. */
    getImageData() {
      if (!cached) cached = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
      return cached;
    },
    /** Drop cached pixels so the memory can be reclaimed. */
    release() {
      cached = null;
    },
  };
}

/** Parse explicit aspect ratio from SVG `viewBox` / `width` / `height` so icons rasterise sharp. */
async function parseSvgDimensions(blob) {
  try {
    const text = (await blob.text()).slice(0, 4096);
    const svgMatch = text.match(/<svg\b[^>]*>/i);
    if (!svgMatch) return null;
    const tag = svgMatch[0];
    const vb = tag.match(/viewBox\s*=\s*["']\s*([-\d.]+)[,\s]+([-\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)\s*["']/i);
    if (vb) {
      const vw = parseFloat(vb[3]);
      const vh = parseFloat(vb[4]);
      if (vw > 0 && vh > 0) return { w: vw, h: vh };
    }
    const wm = tag.match(/\bwidth\s*=\s*["']\s*([\d.]+)(?:px)?\s*["']/i);
    const hm = tag.match(/\bheight\s*=\s*["']\s*([\d.]+)(?:px)?\s*["']/i);
    if (wm && hm) {
      const w = parseFloat(wm[1]);
      const h = parseFloat(hm[1]);
      if (w > 0 && h > 0) return { w, h };
    }
  } catch (err) {
    /* ignore */
  }
  return null;
}

/** Decode a Blob using createImageBitmap, falling back to an <img> element (with cleanup). */
async function decodeBlob(blob, isSvg) {
  if (!isSvg && typeof createImageBitmap === 'function') {
    try {
      const bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' });
      return { source: bmp, cleanup: () => bmp.close() };
    } catch (err) {
      // Fall through to <img> decoding
    }
  }
  const svgHint = isSvg ? await parseSvgDimensions(blob) : null;
  const url = URL.createObjectURL(blob);
  const cleanup = () => URL.revokeObjectURL(url);
  try {
    const img = new Image();
    img.decoding = 'async';
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = () => reject(new Error('decode failed'));
      img.src = url;
    });
    if (isSvg) {
      // Scale SVG intrinsic dimensions up to MAX_DIMENSION BEFORE rasterising so tiny icons stay razor-sharp.
      const baseW = (svgHint && svgHint.w) || img.naturalWidth || 1000;
      const baseH = (svgHint && svgHint.h) || img.naturalHeight || 1000;
      const k = MAX_DIMENSION / Math.max(baseW, baseH);
      img.width = Math.max(1, Math.round(baseW * k));
      img.height = Math.max(1, Math.round(baseH * k));
    } else if (!img.naturalWidth || !img.naturalHeight) {
      img.width = 1000;
      img.height = 1000;
    }
    return { source: img, cleanup };
  } catch (err) {
    cleanup();
    throw err;
  }
}

function sourceSize(source, isSvg) {
  if (isSvg && source.width && source.height) {
    return { w: source.width, h: source.height };
  }
  return {
    w: source.naturalWidth || source.width || 0,
    h: source.naturalHeight || source.height || 0,
  };
}

/**
 * Load an image from a File or Blob.
 * @param {File|Blob} file
 * @returns {Promise<ReturnType<typeof imageFromCanvas>>}
 * @throws {ImageLoadError}
 */
export async function loadImageFile(file) {
  if (!file) throw new ImageLoadError('empty', 'No file was provided.');
  const looksLikeImage = (file.type && file.type.startsWith('image/')) || IMAGE_EXTENSIONS.test(file.name || '');
  if (!looksLikeImage) {
    throw new ImageLoadError('unsupported', `"${file.name || 'This file'}" is not an image. Try a JPG, PNG, WebP or GIF.`);
  }
  if (file.size > MAX_FILE_BYTES) {
    throw new ImageLoadError('too-large', 'This file is larger than 60 MB. Try a smaller or compressed version.');
  }
  const isSvg = file.type === 'image/svg+xml' || /\.svg$/i.test(file.name || '');
  let decoded;
  try {
    decoded = await decodeBlob(file, isSvg);
  } catch (err) {
    throw new ImageLoadError('decode', 'The browser could not read this image. Try saving it as JPG or PNG first.');
  }
  const { source, cleanup } = decoded;
  let scaled;
  try {
    const { w, h } = sourceSize(source, isSvg);
    if (!w || !h) throw new ImageLoadError('empty', 'This image has no pixels to draw.');
    if (w * h > MAX_SOURCE_PIXELS) {
      throw new ImageLoadError('too-large', `This image is ${Math.round((w * h) / 1e6)} megapixels. Please use one under 120 MP.`);
    }
    const target = fitWithin(w, h);
    scaled = scaleHighQuality(source, w, h, target.width, target.height);
  } finally {
    cleanup();
  }
  const name = (file.name || 'image').replace(/\.[^.]+$/, '');
  const flat = flattenTransparency(scaled);
  return imageFromCanvas(flat.canvas, name, flat.imageData);
}

/** Wrap an existing canvas (webcam frame, generated sample), resizing if needed. */
export function loadImageCanvas(source, name = 'image') {
  if (!source || !source.width || !source.height) {
    throw new ImageLoadError('empty', 'This image has no pixels to draw.');
  }
  const target = fitWithin(source.width, source.height);
  const canvas =
    target.width === source.width && target.height === source.height
      ? drawScaled(source, target.width, target.height)
      : scaleHighQuality(source, source.width, source.height, target.width, target.height);
  const flat = flattenTransparency(canvas);
  return imageFromCanvas(flat.canvas, name, flat.imageData);
}
