/**
 * Settings: per-mode parameters plus global preferences, persisted in localStorage.
 * Hardened against tampered/corrupted JSON (primitives, arrays, null, empty strings).
 */
const KEY = 'inkflow.settings.v1';
const HEX = /^#[0-9a-f]{6}$/i;

const isPlainObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

export function defaultsFor(mode) {
  const out = {};
  for (const c of mode.controls) if (c.id) out[c.id] = c.default;
  return out;
}

/** Coerce one stored value to something valid for the control (or its default). */
function sanitize(control, value) {
  switch (control.type) {
    case 'range': {
      // Reject null, booleans, empty strings, arrays and objects so they never coerce to 0 -> min.
      if (typeof value !== 'number' && (typeof value !== 'string' || value.trim() === '')) {
        return control.default;
      }
      const n = Number(value);
      if (!Number.isFinite(n)) return control.default;
      return Math.min(control.max, Math.max(control.min, n));
    }
    case 'select':
      return control.options.some((o) => o.value === value) ? value : control.default;
    case 'color':
      return typeof value === 'string' && HEX.test(value) ? value.toLowerCase() : control.default;
    case 'toggle':
      return typeof value === 'boolean' ? value : control.default;
    default:
      return control.default;
  }
}

export class Settings {
  /** @param {Array} modes registry from modes/index.js */
  constructor(modes) {
    this.modes = modes;
    this.timer = 0;
    this.data = { mode: modes[0].id, speed: 0, loop: false, export: {}, params: {} };
    this.load();
    this._onPageHide = () => this.flush();
    if (typeof window !== 'undefined' && window.addEventListener) {
      window.addEventListener('pagehide', this._onPageHide);
    }
  }

  load() {
    let saved = null;
    try {
      saved = JSON.parse(localStorage.getItem(KEY) || 'null');
    } catch (err) {
      saved = null;
    }
    if (!isPlainObject(saved)) return;
    const mode = this.modes.find((m) => m.id === saved.mode && m.available);
    if (mode) this.data.mode = mode.id;
    if (typeof saved.speed === 'number' && Number.isFinite(saved.speed)) {
      this.data.speed = Math.min(4, Math.max(-2, saved.speed));
    }
    if (typeof saved.loop === 'boolean') this.data.loop = saved.loop;
    if (isPlainObject(saved.export)) this.data.export = saved.export;
    if (isPlainObject(saved.params)) this.data.params = saved.params;
  }

  get mode() {
    return this.data.mode;
  }

  set mode(id) {
    this.data.mode = id;
    this.save();
  }

  get loop() {
    return Boolean(this.data.loop);
  }

  set loop(v) {
    this.data.loop = Boolean(v);
    this.save();
  }

  /** Validated parameter object for a mode (safe even if localStorage holds primitives/arrays). */
  params(mode) {
    const raw = this.data.params[mode.id];
    const saved = isPlainObject(raw) ? raw : {};
    const out = defaultsFor(mode);
    for (const c of mode.controls) {
      if (c.id && Object.prototype.hasOwnProperty.call(saved, c.id)) {
        out[c.id] = sanitize(c, saved[c.id]);
      }
    }
    return out;
  }

  setParam(mode, id, value) {
    const control = mode.controls.find((c) => c.id === id);
    const clean = control ? sanitize(control, value) : value;
    this.data.params[mode.id] = { ...this.params(mode), [id]: clean };
    this.save();
  }

  setParams(mode, values) {
    const next = { ...this.params(mode) };
    for (const [id, value] of Object.entries(values)) {
      const control = mode.controls.find((c) => c.id === id);
      next[id] = control ? sanitize(control, value) : value;
    }
    this.data.params[mode.id] = next;
    this.save();
  }

  reset(mode) {
    delete this.data.params[mode.id];
    this.save();
  }

  get speed() {
    return this.data.speed;
  }

  set speed(v) {
    this.data.speed = v;
    this.save();
  }

  exportPrefs() {
    return this.data.export;
  }

  setExportPref(key, value) {
    this.data.export = { ...this.data.export, [key]: value };
    this.save();
  }

  save() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 300);
  }

  flush() {
    clearTimeout(this.timer);
    try {
      localStorage.setItem(KEY, JSON.stringify(this.data));
    } catch (err) {
      /* storage full or blocked */
    }
  }

  destroy() {
    this.flush();
    if (typeof window !== 'undefined' && window.removeEventListener) {
      window.removeEventListener('pagehide', this._onPageHide);
    }
  }
}
