/**
 * Accessible actionable toasts:
 *   - Uses pre-mounted aria-live regions inside `#toasts` so screen readers reliably announce messages
 *   - Supports optional action button (e.g. "Reload now" on PWA update, "Share" / "Save again" on export)
 *   - Displays crisp status icons (`check`, `info`, `error`), pauses timeout on hover/focus,
 *     and cleans up eviction timers cleanly
 */
import { icon } from './icons.js';

const MAX_VISIBLE = 3;
const ICONS = { info: 'info', success: 'check', error: 'error' };
const activeDismissers = new WeakMap();

function announce(host, message, assertive) {
  const sel = assertive ? '.sr-live-assertive' : '.sr-live-polite';
  let region = host.querySelector(sel);
  if (!region) {
    region = document.createElement('div');
    region.className = `sr-only ${assertive ? 'sr-live-assertive' : 'sr-live-polite'}`;
    region.setAttribute('aria-live', assertive ? 'assertive' : 'polite');
    region.setAttribute('aria-atomic', 'true');
    host.appendChild(region);
  }
  region.textContent = '';
  requestAnimationFrame(() => {
    region.textContent = message;
  });
}

/**
 * @param {string} message
 * @param {{
 *   type?: 'info'|'success'|'error',
 *   timeout?: number,
 *   action?: { label: string, onClick: () => void } | null
 * }} [options]
 * @returns {() => void} function that dismisses the toast
 */
export function toast(message, { type = 'info', timeout = 4600, action = null } = {}) {
  const host = document.getElementById('toasts');
  if (!host) return () => {};

  announce(host, message, type === 'error');

  const el = document.createElement('div');
  el.className = `toast toast-${type}`;

  const glyph = document.createElement('span');
  glyph.className = 'toast-icon';
  glyph.innerHTML = icon(ICONS[type] || 'info', 17);

  const text = document.createElement('span');
  text.className = 'toast-msg';
  text.textContent = message;
  el.append(glyph, text);

  let timer = 0;
  let dismissed = false;
  const dismiss = () => {
    if (dismissed) return;
    dismissed = true;
    clearTimeout(timer);
    el.classList.remove('in');
    setTimeout(() => el.remove(), 260);
  };
  activeDismissers.set(el, dismiss);

  if (action && action.label && typeof action.onClick === 'function') {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'toast-action';
    btn.textContent = action.label;
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      dismiss();
      action.onClick();
    });
    el.appendChild(btn);
  }

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'toast-close';
  closeBtn.setAttribute('aria-label', 'Dismiss notice');
  closeBtn.innerHTML = icon('close', 14);
  closeBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    dismiss();
  });
  el.appendChild(closeBtn);

  host.appendChild(el);
  const visible = [...host.querySelectorAll(':scope > .toast')];
  while (visible.length > MAX_VISIBLE) {
    const oldest = visible.shift();
    const fn = activeDismissers.get(oldest);
    if (fn) fn();
    else oldest.remove();
  }

  // Double-rAF guarantees initial transform state paints before transitioning in.
  requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add('in')));

  const startTimer = () => {
    clearTimeout(timer);
    if (timeout > 0) timer = setTimeout(dismiss, timeout);
  };
  startTimer();

  el.addEventListener('mouseenter', () => clearTimeout(timer));
  el.addEventListener('mouseleave', startTimer);
  el.addEventListener('focusin', () => clearTimeout(timer));
  el.addEventListener('focusout', startTimer);
  el.addEventListener('click', dismiss);

  return dismiss;
}
