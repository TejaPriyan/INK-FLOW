/**
 * App: the controller that connects modes, engine, exporters, and UI.
 *
 * Fixes & upgrades in v0.5:
 *   - Fixes `loadFile()` concurrency race + never hides active build busy overlay on decode failure
 *   - Fixes `runBuild()` clearing stale timers, preserving `pendingFresh`, and caching AFTER token check
 *   - Passes previous analysis into `mode.analyze(..., prev)` for String Art incremental continuation
 *   - Skips heavy debounce on cache hits (`covers()`) and prevents heavy `change` from aborting active workers
 *   - Clears `#mode-status` on mode switch; Restart rebuilds selected mode if a switch was cancelled
 *   - Drops renderer snapshots (~96 MB) before heavy exports & restores focus to `#btn-export`
 *   - Attaches Safari/mobile "Save again" & "Share" actions on export toasts
 *   - Locks paste/drop during exports & dialogs; fixes paste on non-text inputs + drag `depth` leaks
 *   - Auto-closes mobile bottom sheet on sample/upload/preset & viewport resize > 900px; sets `inert`
 *   - Supports PWA OS `file_handlers` (`launchQueue`) and `share_target` (`?shared=1`)
 *   - Complete `destroy()` resource & event-listener teardown
 */
import { MODES, getMode, analysisKey } from './modes/index.js';
import { Settings } from './ui/settings.js';
import { initTheme } from './ui/theme.js';
import { toast } from './ui/toast.js';
import { hydrateIcons } from './ui/icons.js';
import { createTabs } from './ui/tabs.js';
import { createSidebar } from './ui/sidebar.js';
import { createStage } from './ui/stage.js';
import { createTimeline } from './ui/timeline.js';
import { createExportMenu } from './ui/exportMenu.js';
import { installShortcuts } from './ui/shortcuts.js';
import { takeWebcamPhoto } from './ui/webcam.js';
import { Renderer } from './engine/renderer.js';
import { Playback } from './engine/playback.js';
import { loadImageFile, loadImageCanvas, ImageLoadError, drawingSize } from './core/loadImage.js';
import { createSample } from './core/samples.js';
import { CancelledError } from './core/job.js';
import { exporters } from './export/index.js';
import { canShareFile, shareBlob, downloadBlob } from './export/download.js';

const CACHE_LIMIT = 6;
const HEAVY_DEBOUNCE_MS = 280;
const $ = (selector) => document.querySelector(selector);
const TEXT_INPUTS = new Set(['text', 'search', 'email', 'url', 'number', 'password', 'tel']);

export class App {
  constructor() {
    this.settings = new Settings(MODES);
    this.mode = getMode(this.settings.mode);
    this.image = null;
    this.sampleId = null;
    this.drawing = null;
    this.cache = new Map();
    this.token = 0;
    this.fileToken = 0;
    this.abort = null;
    this.buildTimer = 0;
    this.buildRaf = 0;
    this.pendingFresh = false;
    this.locked = false;
    this.building = false;
    this.ac = new AbortController();
    this.motionMedia = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
    this.reducedMotion = Boolean(this.motionMedia && this.motionMedia.matches);
    this.closeDrawer = () => {};
  }

  // ------------------------------------------------------------------ startup

  start() {
    hydrateIcons(document);
    this.themeHandle = initTheme($('#btn-theme'));

    if (this.motionMedia) {
      this.motionMedia.addEventListener('change', (e) => {
        this.reducedMotion = e.matches;
      }, { signal: this.ac.signal });
    }

    this.canvas = $('#canvas');
    this.renderer = new Renderer(this.canvas, { showPen: true });
    this.playback = new Playback({ onFrame: (t) => this.renderer.render(t) });
    this.playback.setLoop(this.settings.loop);

    this.stage = createStage({
      stage: $('#stage'),
      frame: $('#frame'),
      renderer: this.renderer,
      onLayout: () => this.renderer.render(this.playback.time),
    });
    this.timeline = createTimeline(
      {
        playBtn: $('#btn-play'),
        restartBtn: $('#btn-restart'),
        loopBtn: $('#btn-loop'),
        endBtn: $('#btn-end'),
        scrubber: $('#scrubber'),
        curEl: $('#time-cur'),
        totalEl: $('#time-total'),
        speedInput: $('#speed'),
        speedOut: $('#speed-out'),
      },
      this.playback,
      {
        onSpeed: (v) => (this.settings.speed = v),
        onLoop: (v) => (this.settings.loop = v),
        onRestart: () => this.restart(),
      }
    );
    this.timeline.setSpeedSlider(this.settings.speed);
    this.timeline.setLoop(this.settings.loop);

    this.tabs = createTabs($('#tabs'), MODES, { onSelect: (id) => this.selectMode(id) });
    this.sidebar = createSidebar($('#sidebar'), {
      onFile: (file) => this.loadFile(file),
      onSample: (id) => {
        this.closeDrawer();
        this.loadSample(id);
      },
      onPaste: () => this.pasteFromClipboard(),
      onWebcam: () => this.useWebcam(),
      onParam: (id, value, control, final) => this.onParam(id, value, control, final),
      onPreset: (preset) => {
        this.closeDrawer();
        this.applyPreset(preset);
      },
      onReset: () => this.resetMode(),
    });
    this.exportMenu = createExportMenu({
      button: $('#btn-export'),
      pop: $('#export-pop'),
      settings: this.settings,
      exporters,
      host: {
        getDrawing: () => this.drawing,
        getModeId: () => this.exportModeId(),
        getSpeed: () => this.playback.speed,
        run: (exporter, values) => this.runExport(exporter, values),
      },
    });
    this.exportMenu.setEnabled(false);

    this.uninstallShortcuts = installShortcuts({
      playback: this.playback,
      modeCount: MODES.length,
      selectModeByIndex: (i) => this.selectMode(MODES[i].id),
      restart: () => this.restart(),
      isLocked: () => this.locked,
      toggleLoop: () => {
        this.timeline.setLoop(!this.playback.loop);
        this.settings.loop = this.playback.loop;
        toast(this.playback.loop ? 'Loop playback enabled.' : 'Loop playback off.', { timeout: 2000 });
      },
      setCompare: (on) => this.stage.setCompare(on),
      resetZoom: () => this.stage.resetZoom(),
      toggleTheater: () => this.stage.toggleTheater(),
      togglePen: () => {
        this.renderer.showPen = !this.renderer.showPen;
        this.renderer.render(this.playback.time);
        toast(this.renderer.showPen ? 'Pen / hand cursor shown.' : 'Pen / hand cursor hidden.', { timeout: 2000 });
      },
    });
    this.installGlobalHandlers();
    this.installDrawer();
    this.installOsIntegration();

    this.activateMode(this.mode);
    this.loadSample('portrait');
  }

  // -------------------------------------------------------------------- modes

  selectMode(id) {
    const mode = getMode(id);
    if (!mode.available) {
      toast(`${mode.label} is not available yet.`);
      return;
    }
    if (mode.id === this.mode.id) return;
    this.activateMode(mode);
    this.sidebar.setStatus('');
    this.exportMenu.close({ restoreFocus: false });
    this.exportMenu.setEnabled(false);
    if (this.image) this.runBuild({ fresh: true });
  }

  exportModeId() {
    return (this.drawing && this.drawing.meta && this.drawing.meta.mode) || this.mode.id;
  }

  activateMode(mode) {
    this.mode = mode;
    this.settings.mode = mode.id;
    document.documentElement.dataset.mode = mode.ink;
    this.tabs.setActive(mode.id);
    this.sidebar.setMode(mode, this.settings.params(mode));
  }

  // ------------------------------------------------------------------- images

  loadSample(id) {
    this.fileToken++;
    const { canvas, name } = createSample(id);
    this.setImage(loadImageCanvas(canvas, name), id);
  }

  async loadFile(file) {
    if (this.locked) return;
    const myFileToken = ++this.fileToken;
    const busyAlreadyRunning = this.building;
    let image;
    if (!busyAlreadyRunning) this.stage.showBusy({ title: 'Reading your image' });
    try {
      image = await loadImageFile(file);
    } catch (err) {
      if (myFileToken !== this.fileToken) return;
      if (!busyAlreadyRunning) this.stage.hideBusy();
      if (err instanceof ImageLoadError) toast(err.message, { type: 'error' });
      else {
        console.error(err);
        toast('Something went wrong while reading that image.', { type: 'error' });
      }
      return;
    }
    if (myFileToken !== this.fileToken) {
      image.release();
      return;
    }
    if (!busyAlreadyRunning) this.stage.hideBusy();
    this.closeDrawer();
    this.setImage(image, null);
  }

  async pasteFromClipboard() {
    if (this.locked) return;
    if (navigator.clipboard && navigator.clipboard.read) {
      try {
        for (const item of await navigator.clipboard.read()) {
          const type = item.types.find((t) => t.startsWith('image/'));
          if (type) {
            const blob = await item.getType(type);
            await this.loadFile(new File([blob], 'pasted-image', { type }));
            return;
          }
        }
        toast('There is no image on the clipboard yet.');
        return;
      } catch (err) {
        /* permission denied or unsupported */
      }
    }
    const coarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
    toast(coarse ? 'Copy an image first, then tap Paste or upload from your photo library.' : 'Press Ctrl+V (⌘V on a Mac) anywhere on the page to paste an image.');
  }

  async useWebcam() {
    if (this.locked) return;
    const photo = await takeWebcamPhoto();
    if (photo && !this.locked) {
      this.fileToken++;
      this.closeDrawer();
      this.setImage(loadImageCanvas(photo, 'camera photo'), null);
    }
  }

  setImage(image, sampleId = null) {
    if (this.image && this.image !== image) this.image.release();
    this.image = image;
    this.sampleId = sampleId;
    this.cache.clear();
    this.drawing = null;
    this.exportMenu.setEnabled(false);
    this.sidebar.setStatus('');

    const size = drawingSize(image.width, image.height);
    this.renderer.showPreview(image.canvas);
    this.stage.setSourceImage(image.canvas);
    this.stage.setAspect(size.width, size.height);
    this.playback.load(0, 0);
    this.canvas.setAttribute('aria-label', `Drawing of ${image.name}`);
    this.sidebar.setImage(image, sampleId);
    this.runBuild({ fresh: true });
  }

  // ----------------------------------------------------------- build pipeline

  remember(key, analysis) {
    this.cache.delete(key);
    this.cache.set(key, analysis);
    while (this.cache.size > CACHE_LIMIT) this.cache.delete(this.cache.keys().next().value);
  }

  scheduleBuild(delay = 0) {
    clearTimeout(this.buildTimer);
    this.buildTimer = 0;
    cancelAnimationFrame(this.buildRaf);
    this.buildRaf = 0;
    if (delay > 0) {
      this.buildTimer = setTimeout(() => {
        this.buildTimer = 0;
        this.runBuild();
      }, delay);
    } else {
      this.buildRaf = requestAnimationFrame(() => {
        this.buildRaf = 0;
        this.runBuild();
      });
    }
  }

  async runBuild({ fresh = false } = {}) {
    clearTimeout(this.buildTimer);
    this.buildTimer = 0;
    cancelAnimationFrame(this.buildRaf);
    this.buildRaf = 0;

    const { mode, image } = this;
    if (!image || !mode.available) return;

    // Preserve a pending fresh start if a slider was nudged while the first build was in flight.
    const wantFresh = fresh || this.pendingFresh || !this.drawing || this.exportModeId() !== mode.id;
    this.pendingFresh = wantFresh;

    const token = ++this.token;
    if (this.abort) this.abort.abort();
    const controller = new AbortController();
    this.abort = controller;

    const params = this.settings.params(mode);
    const key = analysisKey(mode, image, params);
    const prev = this.cache.get(key) || null;
    let analysis = prev;
    if (analysis && mode.covers && !mode.covers(analysis, params)) analysis = null;

    this.building = true;
    try {
      if (!analysis && mode.analyze) {
        this.stage.showBusy({ title: mode.busyTitle || 'Working', onCancel: () => controller.abort() });
        analysis = await mode.analyze(
          image,
          params,
          {
            signal: controller.signal,
            onProgress: (fraction, label) => {
              if (token === this.token) this.stage.setBusy(fraction, label);
            },
          },
          prev
        );
        if (token !== this.token) return;
        this.remember(key, analysis);
      }
      if (token !== this.token) return;
      const drawing = mode.build(analysis, params, { image });
      this.stage.hideBusy();
      this.building = false;
      this.pendingFresh = false;
      this.applyDrawing(drawing, { fresh: wantFresh });
      if (drawing.ops.length === 0) toast(drawing.meta.emptyMessage || 'No edges found. Try lowering the edge threshold.');
    } catch (err) {
      if (token !== this.token) return;
      this.stage.hideBusy();
      this.building = false;
      if (err instanceof CancelledError) this.onCancelled();
      else this.onBuildError(err);
    }
  }

  onCancelled() {
    if (this.drawing) this.exportMenu.setEnabled(true);
    toast(this.drawing ? 'Cancelled. Your previous drawing is still here.' : 'Cancelled. Press Restart to try again.');
  }

  onBuildError(err) {
    console.error(err);
    toast('Something went wrong while drawing. Try a smaller image or other settings.', { type: 'error' });
  }

  applyDrawing(drawing, { fresh }) {
    const wasPlaying = this.playback.playing;
    const progress = fresh ? (this.reducedMotion ? 1 : 0) : this.playback.progress;
    this.drawing = drawing;
    // Set drawing BEFORE stage.setAspect so layout() never paints the OLD drawing at the new aspect.
    this.renderer.setDrawing(drawing);
    this.stage.setAspect(drawing.width, drawing.height);
    this.playback.load(drawing.duration, progress);
    this.exportMenu.setEnabled(true);
    this.sidebar.setStatus(drawing.meta.status);
    if (fresh) {
      if (!this.reducedMotion) this.playback.play();
    } else if (wasPlaying) {
      this.playback.play();
    }
  }

  restart() {
    if (!this.drawing || this.exportModeId() !== this.mode.id) {
      this.runBuild({ fresh: true });
      return;
    }
    this.playback.restart({ autoplay: true });
  }

  // ----------------------------------------------------------- parameter edits

  onParam(id, value, control, final) {
    this.settings.setParam(this.mode, id, value);
    const params = this.settings.params(this.mode);
    this.sidebar.syncPresets(params);

    if (control.heavy) {
      // If `change` fires after the debounced build already started (no pending timer), do NOT abort it.
      if (final && !this.buildTimer && this.building) return;
      // If the cache already covers these params (e.g. lowering String Art `lines`), update immediately!
      const cached = this.image && this.cache.get(analysisKey(this.mode, this.image, params));
      const instantHit = Boolean(cached && (!this.mode.covers || this.mode.covers(cached, params)));
      if (instantHit) this.scheduleBuild(0);
      else this.scheduleBuild(final ? 0 : HEAVY_DEBOUNCE_MS);
    } else {
      this.scheduleBuild(0);
    }
  }

  applyPreset(preset) {
    this.settings.setParams(this.mode, preset.values);
    this.sidebar.setParams(this.settings.params(this.mode));
    this.scheduleBuild(0);
  }

  resetMode() {
    this.settings.reset(this.mode);
    this.sidebar.setParams(this.settings.params(this.mode));
    this.scheduleBuild(0);
    toast('Settings reset to their defaults.');
  }

  // ------------------------------------------------------------------ exports

  setLocked(locked) {
    this.locked = locked;
    for (const sel of ['#top', '#sidebar', '#dock', '#stage-tools']) {
      const node = $(sel);
      if (node) node.inert = locked;
    }
    this.timeline.setDisabled(locked);
  }

  mirror(source) {
    const ctx = this.canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(source, 0, 0, this.canvas.width, this.canvas.height);
  }

  async runExport(exporter, values) {
    const drawing = this.drawing;
    if (!drawing) return;
    const controller = new AbortController();
    const wasPlaying = this.playback.playing;
    const resumeAt = this.playback.time;
    this.playback.pause();
    this.setLocked(true);
    // Free up to ~96 MB of stage snapshots before allocating 3x PNG / 1080p video export canvases.
    this.renderer.clearSnapshots();
    this.stage.showBusy({ title: exporter.busyTitle || `Exporting ${exporter.label}`, delay: 0, onCancel: () => controller.abort() });
    try {
      const res = await exporter.run(
        {
          drawing,
          modeId: this.exportModeId(),
          imageName: this.image ? this.image.name : 'image',
          speed: this.playback.speed,
          currentTime: resumeAt,
          signal: controller.signal,
          progress: (fraction, detail) => this.stage.setBusy(fraction, detail),
          mirror: (canvas) => this.mirror(canvas),
        },
        values
      );
      if (typeof res === 'string') {
        toast(res, { type: 'success' });
      } else if (res && res.message) {
        const shareable = res.blob && res.filename && canShareFile(res.blob, res.filename);
        const action = shareable
          ? { label: 'Share', onClick: () => shareBlob(res.blob, res.filename).catch(() => {}) }
          : res.blob && res.filename
            ? { label: 'Save again', onClick: () => downloadBlob(res.blob, res.filename) }
            : null;
        toast(res.message, { type: 'success', timeout: action ? 8000 : 4600, action });
      }
    } catch (err) {
      if (err instanceof CancelledError) toast('Export cancelled.');
      else {
        console.error(err);
        toast((err && err.message) || 'The export failed.', { type: 'error' });
      }
    } finally {
      this.stage.hideBusy();
      this.setLocked(false);
      this.renderer.dirty = true;
      this.renderer.lastTime = -1;
      this.playback.seek(resumeAt);
      if (wasPlaying && !this.playback.ended) this.playback.play();
      const exportBtn = $('#btn-export');
      if (exportBtn && !exportBtn.disabled) exportBtn.focus({ preventScroll: true });
    }
  }

  // ----------------------------------------------------------- global behaviour

  installGlobalHandlers() {
    const sig = { signal: this.ac.signal };

    // Warn before the brand link reloads and discards an uploaded photo.
    const brand = $('#brand-link');
    if (brand) {
      brand.addEventListener('click', (e) => {
        if (!this.sampleId && this.image) {
          e.preventDefault();
          this.restart();
        }
      }, sig);
    }

    // Paste an image anywhere on the page (allow while range/color/checkbox is focused).
    window.addEventListener('paste', (e) => {
      if (this.locked || document.querySelector('dialog[open]')) return;
      const target = e.target;
      if (target && (target.isContentEditable || target.tagName === 'TEXTAREA' || (target.tagName === 'INPUT' && TEXT_INPUTS.has((target.type || 'text').toLowerCase())))) {
        return;
      }
      const dt = e.clipboardData;
      if (!dt) return;
      let file = [...(dt.files || [])].find((f) => (f.type && f.type.startsWith('image/')) || /\.(jpe?g|png|webp|gif|bmp|avif|svg)$/i.test(f.name || ''));
      if (!file && dt.items) {
        for (const item of dt.items) {
          if (item.kind === 'file') {
            const candidate = item.getAsFile();
            if (candidate) { file = candidate; break; }
          }
        }
      }
      if (file) {
        e.preventDefault();
        this.loadFile(file);
      }
    }, sig);

    // Drag and drop a file anywhere on the page, with robust stuck-overlay cleanup.
    let depth = 0;
    const hasFiles = (e) => !this.locked && !document.querySelector('dialog[open]') && e.dataTransfer && [...e.dataTransfer.types].includes('Files');
    const clearDrop = () => {
      depth = 0;
      this.stage.setDropActive(false);
      this.sidebar.setDropActive(false);
    };
    window.addEventListener('dragenter', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth++;
      this.stage.setDropActive(true);
      this.sidebar.setDropActive(true);
    }, sig);
    window.addEventListener('dragover', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    }, sig);
    window.addEventListener('dragleave', (e) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) clearDrop();
    }, sig);
    window.addEventListener('drop', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      clearDrop();
      const files = [...e.dataTransfer.files];
      const file = files.find((f) => f.type.startsWith('image/')) || files[0];
      if (file) this.loadFile(file);
    }, sig);
    window.addEventListener('dragend', clearDrop, sig);
    window.addEventListener('blur', clearDrop, sig);

    // After a mouse click on transport/action buttons, return focus so Space toggles playback.
    document.addEventListener('click', (e) => {
      const button = e.target.closest && e.target.closest('button');
      if (button && e.detail > 0 && !button.closest('dialog, [role="tablist"], #export-pop, .toasts')) button.blur();
    }, sig);

    window.addEventListener('unhandledrejection', (e) => {
      if (e.reason instanceof CancelledError) {
        e.preventDefault();
        return;
      }
      console.error(e.reason);
      toast('Something unexpected went wrong.', { type: 'error' });
    }, sig);
  }

  /** Mobile: bottom sheet with inert background, Escape/dialog guard, breakpoint reset & release velocity. */
  installDrawer() {
    const sig = { signal: this.ac.signal };
    const button = $('#btn-controls');
    const scrim = $('#scrim');
    const side = $('#sidebar');
    const head = $('#sheet-head');
    const close = $('#btn-sheet-close');
    const narrowMedia = window.matchMedia('(max-width: 900px)');
    const isOpen = () => document.body.classList.contains('drawer-open');

    const set = (open) => {
      const next = Boolean(open && narrowMedia.matches);
      const was = isOpen();
      document.body.classList.toggle('drawer-open', next);
      button.setAttribute('aria-expanded', String(next));
      scrim.hidden = !next;
      if (next) {
        side.setAttribute('role', 'dialog');
        side.setAttribute('aria-modal', 'true');
      } else {
        side.removeAttribute('role');
        side.removeAttribute('aria-modal');
      }
      if (!this.locked) {
        for (const sel of ['#top', '#stage', '#dock']) {
          const el = $(sel);
          if (el) el.inert = next;
        }
      }
      if (next && !was) close.focus({ preventScroll: true });
      if (!next && was && narrowMedia.matches) button.focus({ preventScroll: true });
    };
    this.closeDrawer = () => {
      if (isOpen()) set(false);
    };

    button.addEventListener('click', () => set(!isOpen()), sig);
    close.addEventListener('click', () => set(false), sig);
    scrim.addEventListener('click', () => set(false), sig);
    narrowMedia.addEventListener('change', (e) => {
      if (!e.matches && isOpen()) set(false);
    }, sig);
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && isOpen() && !document.querySelector('dialog[open]')) {
        e.preventDefault();
        set(false);
      }
    }, sig);

    // Drag the sheet header downwards to dismiss (uses instantaneous release velocity).
    let drag = null;
    head.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || e.target.closest('button')) return;
      const now = performance.now();
      drag = { id: e.pointerId, startY: e.clientY, lastY: e.clientY, lastT: now, vy: 0, dy: 0 };
      head.setPointerCapture(e.pointerId);
      side.style.transition = 'none';
    }, sig);
    head.addEventListener('pointermove', (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const now = performance.now();
      const dt = Math.max(1, now - drag.lastT);
      drag.vy = (e.clientY - drag.lastY) / dt;
      drag.lastY = e.clientY;
      drag.lastT = now;
      drag.dy = Math.max(0, e.clientY - drag.startY);
      side.style.transform = `translateY(${drag.dy}px)`;
    }, sig);
    const release = (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const { dy, vy } = drag;
      drag = null;
      side.style.transition = '';
      side.style.transform = '';
      if (e.type !== 'pointercancel' && (dy > 90 || (vy > 0.55 && dy > 24))) set(false);
    };
    head.addEventListener('pointerup', release, sig);
    head.addEventListener('pointercancel', release, sig);
  }

  /** Support OS PWA "Open with InkFlow" (file_handlers) and mobile Share Target (`?shared=1`). */
  installOsIntegration() {
    if ('launchQueue' in window && window.launchQueue && typeof window.launchQueue.setConsumer === 'function') {
      window.launchQueue.setConsumer(async (launchParams) => {
        if (!launchParams || !launchParams.files || !launchParams.files.length) return;
        try {
          const file = await launchParams.files[0].getFile();
          if (file) this.loadFile(file);
        } catch (err) {
          console.error(err);
        }
      });
    }
    const params = new URLSearchParams(window.location.search);
    if (params.has('shared') && 'caches' in window) {
      caches.open('inkflow-share').then(async (cache) => {
        const res = await cache.match('./__shared_image__');
        if (!res) return;
        const blob = await res.blob();
        await cache.delete('./__shared_image__');
        if (blob && blob.size > 0) {
          this.loadFile(new File([blob], 'shared-image.png', { type: blob.type || 'image/png' }));
        }
      }).catch(() => {});
    }
  }

  destroy() {
    clearTimeout(this.buildTimer);
    cancelAnimationFrame(this.buildRaf);
    if (this.abort) this.abort.abort();
    this.ac.abort();
    if (this.uninstallShortcuts) this.uninstallShortcuts();
    if (this.themeHandle) this.themeHandle.destroy();
    if (this.tabs) this.tabs.destroy();
    if (this.timeline) this.timeline.destroy();
    if (this.exportMenu) this.exportMenu.destroy();
    if (this.playback) this.playback.destroy();
    if (this.stage) this.stage.destroy();
    if (this.sidebar) this.sidebar.destroy();
    if (this.renderer) this.renderer.destroy();
    if (this.settings) this.settings.destroy();
    if (this.image) this.image.release();
  }
}
