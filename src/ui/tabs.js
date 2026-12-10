/**
 * Mode tabs (WAI-ARIA tabs pattern: roving tabindex, arrow keys, Home/End).
 * Renders each mode's hand-drawn icon alongside its label and cleans up ResizeObserver on destroy().
 */
import { icon } from './icons.js';

export function createTabs(nav, modes, { onSelect }) {
  const buttons = new Map();
  const ac = new AbortController();
  const sig = { signal: ac.signal };

  nav.replaceChildren();
  modes.forEach((mode, index) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'tab';
    b.id = `tab-${mode.id}`;
    b.dataset.mode = mode.id;
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-controls', 'tabpanel');
    b.setAttribute('aria-selected', 'false');
    b.tabIndex = -1;
    b.style.setProperty('--tab-ink', `var(--ink-${mode.ink})`);
    b.title = `${mode.label} (key ${index + 1})`;
    if (!mode.available) {
      b.setAttribute('aria-disabled', 'true');
      b.setAttribute('aria-label', `${mode.label}, coming soon`);
    }
    b.innerHTML =
      `<span class="tab-glyph" aria-hidden="true">${icon(mode.icon, 15)}</span>` +
      `<span class="tab-label">${mode.label}</span>` +
      (mode.available ? '' : '<span class="tab-soon" aria-hidden="true">soon</span>');
    b.addEventListener('click', () => onSelect(mode.id), sig);
    nav.appendChild(b);
    buttons.set(mode.id, b);
  });

  nav.addEventListener('keydown', (e) => {
    const keys = ['ArrowLeft', 'ArrowRight', 'Home', 'End'];
    if (!keys.includes(e.key)) return;
    const list = [...buttons.values()];
    const current = list.indexOf(document.activeElement);
    const base = current < 0 ? 0 : current;
    let next = base;
    if (e.key === 'ArrowRight') next = (base + 1) % list.length;
    if (e.key === 'ArrowLeft') next = (base - 1 + list.length) % list.length;
    if (e.key === 'Home') next = 0;
    if (e.key === 'End') next = list.length - 1;
    e.preventDefault();
    list[next].focus();
    if (list[next].getAttribute('aria-disabled') !== 'true') list[next].click();
  }, sig);

  const updateFade = () => {
    const room = nav.scrollWidth - nav.clientWidth;
    nav.style.setProperty('--fade-l', room > 1 && nav.scrollLeft > 4 ? '26px' : '0px');
    nav.style.setProperty('--fade-r', room > 1 && nav.scrollLeft < room - 4 ? '26px' : '0px');
  };
  nav.addEventListener('scroll', updateFade, { passive: true, signal: ac.signal });
  const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(updateFade) : null;
  if (ro) ro.observe(nav);
  updateFade();

  return {
    setActive(id) {
      for (const [modeId, b] of buttons) {
        const on = modeId === id;
        b.setAttribute('aria-selected', String(on));
        b.tabIndex = on ? 0 : -1;
      }
      const active = buttons.get(id);
      if (active && nav.scrollWidth > nav.clientWidth) {
        const calm = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        active.scrollIntoView({ inline: 'center', block: 'nearest', behavior: calm ? 'auto' : 'smooth' });
      }
      const panel = document.getElementById('tabpanel');
      if (panel) panel.setAttribute('aria-labelledby', `tab-${id}`);
    },
    destroy() {
      ac.abort();
      if (ro) ro.disconnect();
    },
  };
}
