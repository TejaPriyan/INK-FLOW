/**
 * 3-state Light ("Vellum"), Dark ("Inkwell"), and Auto (follows OS preference live) theme.
 * Strictly validates stored values so `<meta name="theme-color">` is never corrupted.
 */
import { icon } from './icons.js';

const KEY = 'inkflow.theme';
const VALID = new Set(['light', 'dark', 'auto']);
const META_COLORS = { light: '#f6f8fb', dark: '#222a52' };

function readPref() {
  try {
    const raw = localStorage.getItem(KEY);
    return VALID.has(raw) ? raw : 'auto';
  } catch (err) {
    return 'auto';
  }
}

function writePref(pref) {
  try {
    if (pref === 'auto') localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, pref);
  } catch (err) {
    /* private mode */
  }
}

/**
 * @param {HTMLButtonElement} button toggle button
 * @param {(theme: 'light'|'dark') => void} [onChange]
 * @returns {{ destroy: () => void }}
 */
export function initTheme(button, onChange) {
  const root = document.documentElement;
  const media = window.matchMedia('(prefers-color-scheme: dark)');
  const meta = document.querySelector('meta[name="theme-color"]');
  let pref = readPref();

  const resolve = (p) => (p === 'auto' ? (media.matches ? 'dark' : 'light') : p);

  const apply = (nextPref) => {
    pref = VALID.has(nextPref) ? nextPref : 'auto';
    const theme = resolve(pref);
    root.dataset.theme = theme;
    button.setAttribute('aria-pressed', String(theme === 'dark'));
    const iconName = pref === 'auto' ? 'autoTheme' : theme === 'dark' ? 'moon' : 'sun';
    const label =
      pref === 'auto'
        ? `Theme: Auto (${theme}) — click to switch`
        : pref === 'dark'
          ? 'Theme: Dark — click for Light'
          : 'Theme: Light — click for Auto';
    button.innerHTML = icon(iconName, 19);
    button.title = label;
    button.setAttribute('aria-label', label);
    if (meta) meta.setAttribute('content', META_COLORS[theme]);
    if (onChange) onChange(theme);
  };

  apply(pref);

  // Cycle cleanly: Auto -> opposite of current -> other -> Auto
  const onClick = () => {
    const current = resolve(pref);
    let next;
    if (pref === 'auto') next = current === 'dark' ? 'light' : 'dark';
    else if (pref === 'dark') next = 'light';
    else next = 'auto';
    writePref(next);
    apply(next);
  };
  const onMedia = () => {
    if (pref === 'auto') apply('auto');
  };

  button.addEventListener('click', onClick);
  media.addEventListener('change', onMedia);

  return {
    destroy() {
      button.removeEventListener('click', onClick);
      media.removeEventListener('change', onMedia);
    },
  };
}
