/**
 * Interactive Stage:
 *   - Fits canvas into available space, strictly clamps BOTH width & height against maxPixels,
 *     and watches `devicePixelRatio` changes across displays
 *   - Hold-to-Compare original source photo overlay (floating pill button or hold `C` key)
 *   - Smooth 1x-4x Zoom & Pan (wheel, toolbar buttons, drag-to-pan, double-click / `0` reset)
 *   - Theater mode toggle (`F` key or floating expand button)
 *   - Accessible progressbar overlay (immediate show when `delay === 0`, no 1% screen-reader flood)
 */
export function createStage({ stage, frame, renderer, onLayout }) {
  const busy = document.getElementById('busy');
  const busyTitle = busy.querySelector('.busy-title');
  const busyDetail = busy.querySelector('.busy-detail');
  const busyPct = busy.querySelector('.busy-pct');
  const busyBar = busy.querySelector('.bar');
  const busyCancel = busy.querySelector('.busy-cancel');
  const dropHint = document.getElementById('drop-hint');
  const compareCanvas = document.getElementById('compare-canvas');
  const tools = document.getElementById('stage-tools');
  const btnCompare = document.getElementById('btn-compare');
  const btnZoomOut = document.getElementById('btn-zoom-out');
  const btnZoomReset = document.getElementById('btn-zoom-reset');
  const btnZoomIn = document.getElementById('btn-zoom-in');
  const btnTheater = document.getElementById('btn-theater');

  const ac = new AbortController();
  const sig = { signal: ac.signal };

  let aspect = 4 / 3;
  let maxPixels = 2400;
  let raf = 0;
  let showTimer = 0;
  let cancelHandler = null;
  let sourceImage = null;
  let dprMedia = null;

  // Zoom & Pan state
  let zoom = 1;
  let panX = 0;
  let panY = 0;
  let panDrag = null;

  function clampPan() {
    if (zoom <= 1) {
      panX = 0;
      panY = 0;
      return;
    }
    const maxX = (frame.offsetWidth * (zoom - 1)) * 0.5 + 40;
    const maxY = (frame.offsetHeight * (zoom - 1)) * 0.5 + 40;
    panX = Math.max(-maxX, Math.min(maxX, panX));
    panY = Math.max(-maxY, Math.min(maxY, panY));
  }

  function applyTransform() {
    clampPan();
    frame.style.transform = zoom === 1 && panX === 0 && panY === 0
      ? ''
      : `translate(${panX.toFixed(1)}px, ${panY.toFixed(1)}px) scale(${zoom.toFixed(3)})`;
    frame.classList.toggle('is-zoomed', zoom > 1.001);
    if (btnZoomReset) btnZoomReset.textContent = `${Math.round(zoom * 100)}%`;
    if (btnZoomOut) btnZoomOut.disabled = zoom <= 1.001;
    if (btnZoomIn) btnZoomIn.disabled = zoom >= 3.99;
  }

  function setZoom(nextZoom, clientX = null, clientY = null) {
    const clamped = Math.max(1, Math.min(4, nextZoom));
    if (Math.abs(clamped - zoom) < 0.001) return;
    if (clientX != null && clientY != null && clamped > 1) {
      const r = frame.getBoundingClientRect();
      const cx = r.left + r.width * 0.5;
      const cy = r.top + r.height * 0.5;
      const factor = clamped / zoom;
      panX = panX * factor + (clientX - cx) * (1 - factor);
      panY = panY * factor + (clientY - cy) * (1 - factor);
    }
    zoom = clamped;
    if (zoom <= 1.001) {
      zoom = 1;
      panX = 0;
      panY = 0;
    }
    applyTransform();
  }

  function paintCompareCanvas() {
    if (!compareCanvas || !sourceImage) return;
    const w = Math.max(1, renderer.canvas.width);
    const h = Math.max(1, renderer.canvas.height);
    if (compareCanvas.width !== w) compareCanvas.width = w;
    if (compareCanvas.height !== h) compareCanvas.height = h;
    const ctx = compareCanvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, w, h);
    // String Art centre-crops to a square; mirror that crop when comparing String Art!
    const isSquareCrop = Math.abs(aspect - 1) < 0.01 && sourceImage.width !== sourceImage.height;
    if (isSquareCrop) {
      const side = Math.min(sourceImage.width, sourceImage.height);
      const ox = Math.floor((sourceImage.width - side) / 2);
      const oy = Math.floor((sourceImage.height - side) / 2);
      ctx.drawImage(sourceImage, ox, oy, side, side, 0, 0, w, h);
    } else {
      ctx.drawImage(sourceImage, 0, 0, w, h);
    }
  }

  function setCompare(on) {
    const active = Boolean(on && sourceImage);
    if (active) paintCompareCanvas();
    frame.classList.toggle('is-comparing', active);
    if (btnCompare) btnCompare.setAttribute('aria-pressed', String(active));
  }

  function layout() {
    raf = 0;
    const rect = stage.getBoundingClientRect();
    const pad = rect.width < 700 ? 12 : 30;
    const availW = Math.max(120, rect.width - pad * 2);
    const availH = Math.max(120, rect.height - pad * 2);
    let w = availW;
    let h = w / aspect;
    if (h > availH) {
      h = availH;
      w = h * aspect;
    }
    w = Math.max(1, Math.floor(w));
    h = Math.max(1, Math.floor(h));
    frame.style.width = `${w}px`;
    frame.style.height = `${h}px`;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    let pixelWidth = Math.round(w * dpr);
    let pixelHeight = Math.round(h * dpr);
    const long = Math.max(pixelWidth, pixelHeight);
    if (long > maxPixels) {
      const k = maxPixels / long;
      pixelWidth = Math.round(pixelWidth * k);
      pixelHeight = Math.round(pixelHeight * k);
    }
    pixelWidth = Math.max(1, pixelWidth);
    pixelHeight = Math.max(1, pixelHeight);
    const resized = renderer.resize(pixelWidth, pixelHeight);
    if (resized && frame.classList.contains('is-comparing')) paintCompareCanvas();
    if (resized && onLayout) onLayout();
    applyTransform();
  }

  function schedule() {
    if (!raf) raf = requestAnimationFrame(layout);
  }

  // Watch DPR changes (moving browser window between 1x and 2x displays)
  function watchDpr() {
    if (dprMedia) dprMedia.removeEventListener('change', onDprChange);
    if (typeof window.matchMedia !== 'function') return;
    dprMedia = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
    dprMedia.addEventListener('change', onDprChange, { once: true });
  }
  function onDprChange() {
    schedule();
    watchDpr();
  }
  watchDpr();

  const observer = new ResizeObserver(schedule);
  observer.observe(stage);

  busyCancel.addEventListener('click', () => {
    if (cancelHandler) cancelHandler();
  }, sig);

  // Hold-to-Compare pill button
  if (btnCompare) {
    const start = (e) => {
      if (e.type === 'pointerdown' && e.button !== 0) return;
      setCompare(true);
    };
    const end = () => setCompare(false);
    btnCompare.addEventListener('pointerdown', start, sig);
    btnCompare.addEventListener('pointerup', end, sig);
    btnCompare.addEventListener('pointerleave', end, sig);
    btnCompare.addEventListener('pointercancel', end, sig);
    btnCompare.addEventListener('keydown', (e) => {
      if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); setCompare(true); }
    }, sig);
    btnCompare.addEventListener('keyup', (e) => {
      if (e.key === ' ' || e.key === 'Enter') setCompare(false);
    }, sig);
    btnCompare.addEventListener('blur', end, sig);
  }

  // Zoom controls & wheel/drag-pan interactions
  if (btnZoomIn) btnZoomIn.addEventListener('click', () => setZoom(zoom * 1.35), sig);
  if (btnZoomOut) btnZoomOut.addEventListener('click', () => setZoom(zoom / 1.35), sig);
  if (btnZoomReset) btnZoomReset.addEventListener('click', () => setZoom(1), sig);
  if (btnTheater) {
    btnTheater.addEventListener('click', () => {
      const on = document.body.classList.toggle('theater');
      btnTheater.setAttribute('aria-pressed', String(on));
      schedule();
    }, sig);
  }

  stage.addEventListener('wheel', (e) => {
    if (e.ctrlKey || zoom > 1 || e.altKey) {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      setZoom(zoom * factor, e.clientX, e.clientY);
    }
  }, { passive: false, signal: ac.signal });

  frame.addEventListener('dblclick', () => setZoom(zoom > 1.05 ? 1 : 2), sig);

  frame.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || zoom <= 1.001) return;
    panDrag = { id: e.pointerId, x: e.clientX, y: e.clientY, ox: panX, oy: panY };
    frame.setPointerCapture(e.pointerId);
    frame.classList.add('is-panning');
  }, sig);
  frame.addEventListener('pointermove', (e) => {
    if (!panDrag || e.pointerId !== panDrag.id) return;
    panX = panDrag.ox + (e.clientX - panDrag.x);
    panY = panDrag.oy + (e.clientY - panDrag.y);
    applyTransform();
  }, sig);
  const stopPan = (e) => {
    if (!panDrag || e.pointerId !== panDrag.id) return;
    panDrag = null;
    frame.classList.remove('is-panning');
  };
  frame.addEventListener('pointerup', stopPan, sig);
  frame.addEventListener('pointercancel', stopPan, sig);

  return {
    setAspect(width, height) {
      aspect = width / Math.max(1, height);
      maxPixels = Math.min(3000, Math.round(Math.max(width, height) * 1.5));
      setZoom(1);
      layout();
    },

    setSourceImage(canvas) {
      sourceImage = canvas || null;
      setCompare(false);
      if (tools) tools.hidden = !sourceImage;
    },

    setCompare,
    resetZoom: () => setZoom(1),
    toggleTheater() {
      const on = document.body.classList.toggle('theater');
      if (btnTheater) btnTheater.setAttribute('aria-pressed', String(on));
      schedule();
      return on;
    },

    layout,

    showBusy({ title, onCancel = null, delay = 180 }) {
      clearTimeout(showTimer);
      cancelHandler = onCancel;
      busyTitle.textContent = title;
      busyDetail.textContent = '';
      busyPct.textContent = '0%';
      busyBar.style.setProperty('--p', '0%');
      busyBar.setAttribute('aria-valuenow', '0');
      busyCancel.hidden = !onCancel;
      const reveal = () => {
        busy.hidden = false;
        stage.setAttribute('aria-busy', 'true');
      };
      if (delay <= 0) reveal();
      else showTimer = setTimeout(reveal, delay);
    },

    setBusy(fraction, detail) {
      const pct = Math.round(Math.min(1, Math.max(0, fraction)) * 100);
      busyPct.textContent = `${pct}%`;
      busyBar.style.setProperty('--p', `${pct}%`);
      busyBar.setAttribute('aria-valuenow', String(pct));
      if (detail !== undefined) busyDetail.textContent = detail;
    },

    hideBusy() {
      clearTimeout(showTimer);
      cancelHandler = null;
      busy.hidden = true;
      stage.removeAttribute('aria-busy');
    },

    setDropActive(active) {
      dropHint.hidden = !active;
    },

    destroy() {
      ac.abort();
      observer.disconnect();
      if (dprMedia) dprMedia.removeEventListener('change', onDprChange);
      cancelAnimationFrame(raf);
      clearTimeout(showTimer);
    },
  };
}
