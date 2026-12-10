/**
 * Export popover: rebuilt on open for the active mode, with live descriptions (including
 * speed-aware video duration), focus trapping, enabled-first focus, and clean teardown.
 */
import { createField } from './controls.js';
import { icon } from './icons.js';

export function createExportMenu({ button, pop, settings, exporters, host }) {
  let isOpen = false;
  const ac = new AbortController();

  const valuesFor = (exporter) => {
    const prefs = settings.exportPrefs();
    const values = {};
    for (const opt of exporter.options) {
      const saved = prefs[`${exporter.id}.${opt.id}`];
      if (opt.type === 'select' && Array.isArray(opt.options)) {
        values[opt.id] = opt.options.some((o) => o.value === saved) ? saved : opt.default;
      } else {
        values[opt.id] = saved !== undefined ? saved : opt.default;
      }
    }
    return values;
  };

  function section(exporter) {
    const drawing = host.getDrawing();
    const values = valuesFor(exporter);
    const root = document.createElement('section');
    root.className = 'export-block';

    const heading = document.createElement('h3');
    heading.innerHTML = `${icon(exporter.icon, 18)}<span>${exporter.label}</span>`;
    const hint = document.createElement('p');
    hint.className = 'field-hint';
    hint.textContent = exporter.hint;
    root.append(heading, hint);

    const detail = document.createElement('p');
    detail.className = 'export-detail';
    const refreshDetail = () => {
      const extra = { speed: host.getSpeed ? host.getSpeed() : 1 };
      detail.textContent = exporter.describe && drawing ? exporter.describe(drawing, values, extra) : '';
      detail.hidden = !detail.textContent;
    };

    for (const opt of exporter.options) {
      const field = createField(opt, values[opt.id], (value) => {
        values[opt.id] = value;
        settings.setExportPref(`${exporter.id}.${opt.id}`, value);
        refreshDetail();
      });
      root.appendChild(field.el);
    }
    refreshDetail();
    root.appendChild(detail);

    const go = document.createElement('button');
    go.type = 'button';
    go.className = 'btn btn-ink btn-block';
    go.innerHTML = `${icon(exporter.actionIcon || 'download', 17)}<span>${exporter.action}</span>`;
    const available = !exporter.available || exporter.available();
    if (!available) {
      go.disabled = true;
      hint.textContent = exporter.unavailableReason || 'Not available in this browser.';
    }
    go.addEventListener('click', () => {
      close({ restoreFocus: false });
      host.run(exporter, { ...values });
    });
    root.appendChild(go);
    return root;
  }

  function build() {
    const modeId = host.getModeId();
    const title = document.createElement('h2');
    title.className = 'pop-title';
    title.textContent = 'Export';
    pop.replaceChildren(title);
    for (const exporter of exporters) {
      if (exporter.modes && !exporter.modes.includes(modeId)) continue;
      pop.appendChild(section(exporter));
    }
  }

  const focusables = () => [...pop.querySelectorAll('select:not(:disabled), input:not(:disabled), button:not(:disabled)')];

  function openMenu() {
    if (isOpen || button.disabled) return;
    build();
    isOpen = true;
    pop.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    const list = focusables();
    if (list[0]) list[0].focus();
    document.addEventListener('pointerdown', onOutside, true);
    document.addEventListener('keydown', onKey, true);
  }

  function close({ restoreFocus = true } = {}) {
    if (!isOpen) return;
    isOpen = false;
    pop.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', onOutside, true);
    document.removeEventListener('keydown', onKey, true);
    if (restoreFocus) button.focus();
  }

  function onOutside(e) {
    if (!pop.contains(e.target) && !button.contains(e.target)) close({ restoreFocus: false });
  }

  function onKey(e) {
    if (e.key === 'Escape') {
      e.stopPropagation();
      e.preventDefault();
      close();
      return;
    }
    if (e.key === 'Tab') {
      const list = focusables();
      if (list.length === 0) return;
      const first = list[0];
      const last = list[list.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  }

  button.addEventListener('click', () => (isOpen ? close() : openMenu()), { signal: ac.signal });

  return {
    close,
    isOpen: () => isOpen,
    setEnabled(enabled) {
      button.disabled = !enabled;
      if (!enabled) close({ restoreFocus: false });
    },
    destroy() {
      close({ restoreFocus: false });
      ac.abort();
    },
  };
}
