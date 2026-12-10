/**
 * Sidebar: image intake (drop zone, picker, paste, camera, samples) and the active
 * mode's presets and controls.
 * Upgrades: mode icon in header, smart Reset enabled state, zero duplicate portrait render
 * on startup, dropzone drag-highlight, and full AbortController teardown.
 */
import { createField } from './controls.js';
import { icon } from './icons.js';
import { defaultsFor } from './settings.js';
import { SAMPLES, sampleThumbnail } from '../core/samples.js';

const sameValue = (a, b) => (typeof a === 'number' ? Math.abs(a - b) < 1e-6 : String(a).toLowerCase() === String(b).toLowerCase());

export function createSidebar(root, handlers) {
  const $ = (sel) => root.querySelector(sel);
  const dropzone = $('#dropzone');
  const fileInput = $('#file-input');
  const sampleHost = $('#samples');
  const imageMeta = $('#image-meta');
  const presetHost = $('#presets');
  const controlHost = $('#controls');
  const resetBtn = $('#btn-reset');
  const ac = new AbortController();
  const sig = { signal: ac.signal };

  let mode = null;
  let fields = new Map();
  let presetButtons = [];
  let cachedInitialSample = null; // { id, canvas }

  // ----------------------------------------------------------- image intake
  dropzone.addEventListener('click', () => fileInput.click(), sig);
  dropzone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      fileInput.click();
    }
  }, sig);
  fileInput.addEventListener('change', () => {
    const file = fileInput.files && fileInput.files[0];
    fileInput.value = '';
    if (file) handlers.onFile(file);
  }, sig);
  $('#btn-paste').addEventListener('click', () => handlers.onPaste(), sig);
  $('#btn-webcam').addEventListener('click', () => handlers.onWebcam(), sig);

  sampleHost.replaceChildren();
  const sampleButtons = new Map();
  for (const s of SAMPLES) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'sample';
    b.dataset.id = s.id;
    b.setAttribute('aria-pressed', 'false');
    b.setAttribute('aria-label', `Use the ${s.label} sample`);
    b.innerHTML = '<span class="sample-thumb"></span>';
    const caption = document.createElement('span');
    caption.className = 'sample-name';
    caption.textContent = s.label;
    b.appendChild(caption);
    b.addEventListener('click', () => handlers.onSample(s.id), sig);
    sampleHost.appendChild(b);
    sampleButtons.set(s.id, b);
  }
  let cancelled = false;
  (async function paintThumbnails() {
    for (const s of SAMPLES) {
      await new Promise((r) => setTimeout(r, 30));
      if (cancelled) return;
      const existing = cachedInitialSample && cachedInitialSample.id === s.id ? cachedInitialSample.canvas : null;
      const thumb = sampleThumbnail(s.id, 112, existing);
      sampleButtons.get(s.id).querySelector('.sample-thumb').appendChild(thumb);
    }
    cachedInitialSample = null;
  })();

  resetBtn.addEventListener('click', () => handlers.onReset(), sig);

  // ------------------------------------------------------------- mode panel
  function refreshPresetsAndReset(params) {
    presetButtons.forEach(({ button, preset }) => {
      const on = Object.entries(preset.values).every(([k, v]) => sameValue(params[k], v));
      button.setAttribute('aria-pressed', String(on));
    });
    if (mode) {
      const defs = defaultsFor(mode);
      const isCustom = Object.entries(defs).some(([k, v]) => !sameValue(params[k], v));
      resetBtn.disabled = !isCustom;
      resetBtn.textContent = isCustom ? 'Reset to defaults' : 'Using default settings';
    }
  }

  return {
    setMode(nextMode, params) {
      mode = nextMode;
      const titleEl = $('#mode-title');
      titleEl.innerHTML = `${icon(mode.icon, 18)}<span>${mode.label}</span>`;
      $('#mode-tagline').textContent = mode.tagline;
      presetHost.replaceChildren();
      controlHost.replaceChildren();
      fields = new Map();
      presetButtons = [];
      $('#presets-wrap').hidden = mode.presets.length === 0;
      resetBtn.hidden = mode.controls.length === 0;

      for (const preset of mode.presets) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'chip';
        button.textContent = preset.label;
        button.addEventListener('click', () => handlers.onPreset(preset), sig);
        presetHost.appendChild(button);
        presetButtons.push({ button, preset });
      }

      for (const def of mode.controls) {
        if (def.group) {
          const h = document.createElement('h3');
          h.className = 'group';
          h.textContent = def.group;
          controlHost.appendChild(h);
          continue;
        }
        const field = createField(def, params[def.id], (value, final) => {
          handlers.onParam(def.id, value, def, final);
        });
        fields.set(def.id, field);
        controlHost.appendChild(field.el);
      }
      refreshPresetsAndReset(params);
    },

    setStatus(text) {
      const el = $('#mode-status');
      el.textContent = text || '';
      el.hidden = !text;
    },

    setParams(params) {
      for (const [id, field] of fields) field.set(params[id]);
      refreshPresetsAndReset(params);
    },

    syncPresets(params) {
      refreshPresetsAndReset(params);
    },

    setDropActive(active) {
      dropzone.classList.toggle('is-dragover', Boolean(active));
    },

    setImage(image, sampleId = null) {
      if (sampleId && image.canvas && !cachedInitialSample) {
        cachedInitialSample = { id: sampleId, canvas: image.canvas };
      }
      imageMeta.replaceChildren();
      const name = document.createElement('span');
      name.className = 'meta-name';
      name.textContent = image.name;
      name.title = image.name;
      const size = document.createElement('span');
      size.className = 'meta-size';
      size.textContent = `${image.width} × ${image.height} px`;
      imageMeta.append(name, size);
      for (const [id, b] of sampleButtons) b.setAttribute('aria-pressed', String(id === sampleId));
    },

    destroy() {
      cancelled = true;
      ac.abort();
    },
  };
}
