/**
 * Form-field factory shared by the sidebar (mode controls) and the export panel.
 * Eliminates duplicate non-heavy `input` + `change` rebuilds and exposes thumb-aligned
 * `--pct-num` alongside `--pct`.
 */
let uid = 0;

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function withHint(root, def, id, input) {
  if (!def.hint) return;
  const hint = el('p', 'field-hint', def.hint);
  hint.id = `${id}-hint`;
  input.setAttribute('aria-describedby', hint.id);
  root.appendChild(hint);
}

function rangeField(def, value, id, onInput) {
  const root = el('div', 'field field-range');
  const head = el('div', 'field-head');
  const label = el('label', null, def.label);
  label.htmlFor = id;
  const out = el('output');
  out.htmlFor = id;
  head.append(label, out);

  const input = el('input', 'ruler');
  Object.assign(input, { type: 'range', id, min: def.min, max: def.max, step: def.step || 1 });
  const format = (v) => (def.format ? def.format(v) : String(v));
  const paint = () => {
    const v = Number(input.value);
    const frac = def.max > def.min ? (v - def.min) / (def.max - def.min) : 0;
    out.textContent = format(v);
    input.style.setProperty('--pct', `${frac * 100}%`);
    input.style.setProperty('--pct-num', String(frac));
    input.setAttribute('aria-valuetext', format(v));
  };
  let lastInputVal = value;
  input.addEventListener('input', () => {
    paint();
    lastInputVal = Number(input.value);
    onInput(lastInputVal, false);
  });
  input.addEventListener('change', () => {
    const v = Number(input.value);
    // Non-heavy controls already updated on `input`; skip redundant duplicate rebuild.
    if (!def.heavy && v === lastInputVal) return;
    lastInputVal = v;
    onInput(v, true);
  });

  root.append(head, input);
  withHint(root, def, id, input);
  const set = (v) => {
    input.value = v;
    lastInputVal = Number(v);
    paint();
  };
  set(value);
  return { el: root, set };
}

function selectField(def, value, id, onInput) {
  const root = el('div', 'field field-select');
  const label = el('label', 'field-label', def.label);
  label.htmlFor = id;
  const select = el('select', 'select');
  select.id = id;
  for (const o of def.options) {
    const opt = el('option', null, o.label);
    opt.value = o.value;
    select.appendChild(opt);
  }
  select.addEventListener('change', () => onInput(select.value, true));
  root.append(label, select);
  withHint(root, def, id, select);
  const set = (v) => {
    select.value = v;
  };
  set(value);
  return { el: root, set };
}

function colorField(def, value, id, onInput) {
  const root = el('div', 'field field-color');
  const head = el('div', 'field-head');
  const label = el('label', null, def.label);
  label.htmlFor = id;
  const out = el('output');
  out.htmlFor = id;
  head.append(label, out);
  const input = el('input', 'swatch');
  Object.assign(input, { type: 'color', id });
  let lastVal = String(value).toLowerCase();
  input.addEventListener('input', () => {
    const v = input.value.toLowerCase();
    out.textContent = v.toUpperCase();
    lastVal = v;
    onInput(v, false);
  });
  input.addEventListener('change', () => {
    const v = input.value.toLowerCase();
    if (v === lastVal) return;
    lastVal = v;
    onInput(v, true);
  });
  root.append(head, input);
  withHint(root, def, id, input);
  const set = (v) => {
    const low = String(v).toLowerCase();
    input.value = low;
    lastVal = low;
    out.textContent = low.toUpperCase();
  };
  set(value);
  return { el: root, set };
}

function toggleField(def, value, id, onInput) {
  const root = el('div', 'field field-toggle');
  const wrap = el('label', 'switch');
  wrap.htmlFor = id;
  const input = el('input');
  Object.assign(input, { type: 'checkbox', id });
  input.setAttribute('role', 'switch');
  const track = el('span', 'switch-track');
  track.setAttribute('aria-hidden', 'true');
  wrap.append(input, track, el('span', 'switch-text', def.label));
  input.addEventListener('change', () => onInput(input.checked, true));
  root.appendChild(wrap);
  withHint(root, def, id, input);
  const set = (v) => {
    input.checked = !!v;
  };
  set(value);
  return { el: root, set };
}

const BUILDERS = { range: rangeField, select: selectField, color: colorField, toggle: toggleField };

export function createField(def, value, onInput) {
  const build = BUILDERS[def.type];
  if (!build) throw new Error(`Unknown control type "${def.type}"`);
  const field = build(def, value, `ctl-${++uid}`, onInput);
  return { ...field, def };
}
