/**
 * Inline SVG icon set (24x24 grid, 1.8px round strokes). Hand-drawn for this project,
 * so there is no icon library to load and every glyph inherits `currentColor`.
 */
const PATHS = {
  play: '<path d="M8 5.2v13.6a.6.6 0 0 0 .92.5l10.6-6.8a.6.6 0 0 0 0-1L8.92 4.7A.6.6 0 0 0 8 5.2z" fill="currentColor" stroke="none"/>',
  pause: '<rect x="6.2" y="4.8" width="4" height="14.4" rx="1.1" fill="currentColor" stroke="none"/><rect x="13.8" y="4.8" width="4" height="14.4" rx="1.1" fill="currentColor" stroke="none"/>',
  restart: '<path d="M4 12a8 8 0 1 0 2.6-5.9"/><path d="M4 4.2v4.6h4.6"/>',
  loop: '<path d="M17 2.8 20.2 6 17 9.2"/><path d="M4 11V9a3 3 0 0 1 3-3h13"/><path d="M7 21.2 3.8 18 7 14.8"/><path d="M20 13v2a3 3 0 0 1-3 3H4"/>',
  skipEnd: '<path d="M6 6.2v11.6a.5.5 0 0 0 .78.42l8.4-5.8a.5.5 0 0 0 0-.84l-8.4-5.8A.5.5 0 0 0 6 6.2z" fill="currentColor" stroke="none"/><path d="M18 5.5v13"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2.2M12 19.3v2.2M4.9 4.9l1.6 1.6M17.5 17.5l1.6 1.6M2.5 12h2.2M19.3 12h2.2M4.9 19.1l1.6-1.6M17.5 6.5l1.6-1.6"/>',
  moon: '<path d="M20 14.6A8.2 8.2 0 0 1 9.4 4a8.2 8.2 0 1 0 10.6 10.6z"/>',
  autoTheme: '<circle cx="12" cy="12" r="8"/><path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor" stroke="none"/>',
  upload: '<path d="M12 16V4.5M7.5 9 12 4.5 16.5 9"/><path d="M4.5 15.5v2.8a1.7 1.7 0 0 0 1.7 1.7h11.6a1.7 1.7 0 0 0 1.7-1.7v-2.8"/>',
  clipboard: '<rect x="5.5" y="4.5" width="13" height="16" rx="2"/><path d="M9 4.5v-.8a.7.7 0 0 1 .7-.7h4.6a.7.7 0 0 1 .7.7v.8M9 11h6M9 15h4"/>',
  camera: '<path d="M3.5 8.5a1 1 0 0 1 1-1h2.6l1.4-2h7l1.4 2h2.6a1 1 0 0 1 1 1v9.3a1 1 0 0 1-1 1h-15a1 1 0 0 1-1-1z"/><circle cx="12" cy="13" r="3.6"/>',
  flipCam: '<path d="M7.5 7.5A7.2 7.2 0 0 1 19 10"/><path d="M19.5 6.5V10H16"/><path d="M16.5 16.5A7.2 7.2 0 0 1 5 14"/><path d="M4.5 17.5V14H8"/>',
  download: '<path d="M12 4v11M7.5 10.8 12 15.3l4.5-4.5"/><path d="M4.5 19.5h15"/>',
  share: '<circle cx="18" cy="5.5" r="2.3"/><circle cx="6" cy="12" r="2.3"/><circle cx="18" cy="18.5" r="2.3"/><path d="m8.1 13.1 7.8 4.3M15.9 6.6 8.1 10.9"/>',
  image: '<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><circle cx="9" cy="10" r="1.8"/><path d="m20.5 16-4.8-4.8L7 19.5"/>',
  video: '<rect x="3" y="6" width="13" height="12" rx="2"/><path d="m16 10.4 5-3v9.2l-5-3"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  sliders: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
  pencil: '<path d="M4 20l.9-4L16.3 4.6a2 2 0 0 1 2.9 2.9L7.8 18.9z"/><path d="m14.6 6.3 3.1 3.1"/>',
  portrait: '<path d="M12 2.8 4.2 14l4 1.6L12 21.2l3.8-5.6 4-1.6Z"/><path d="M12 2.8v10"/><circle cx="12" cy="14" r="1.4" fill="currentColor" stroke="none"/>',
  brush: '<path d="M20 4 11.5 12.5"/><path d="M9.8 11.8c-2.5 0-4.1 1.6-4.1 3.6 0 1.4-.9 2.8-2.4 3.4 4.1 1.1 9.2.4 10.2-3.6z"/>',
  squiggle: '<path d="M3 16.5c2-8 5-9.5 6-5.2s3 7 6 1.6 3.4-9.2 6-6.4"/>',
  string: '<circle cx="12" cy="12" r="8.6"/><path d="M5.4 6.6 18.6 17.4M12 3.4v17.2M3.4 12h17.2M7 19.2 17 4.8"/>',
  board: '<rect x="3" y="4" width="18" height="12" rx="1.6"/><path d="m8 20 2-4M16 20l-2-4M7 8.5h6M7 11.5h3.5"/>',
  list: '<path d="M8.5 6h11M8.5 12h11M8.5 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01"/>',
  file: '<path d="M14 3.5H7.5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2V8z"/><path d="M14 3.5V8h4.5M9 13h6M9 16.5h4"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5.2M12 7.8v.1"/>',
  error: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.8v5M12 16v.2"/>',
  compare: '<path d="M2.5 12s3.8-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.8 6.5-9.5 6.5S2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>',
  zoomIn: '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2M11 8v6M8 11h6"/>',
  zoomOut: '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2M8 11h6"/>',
  fullscreen: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
};

/** Markup for an icon. */
export function icon(name, size = 18) {
  const body = PATHS[name] || '';
  return `<svg class="icon" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`;
}

/** Fill every `[data-icon]` element under root with its glyph (before any text). */
export function hydrateIcons(root = document) {
  root.querySelectorAll('[data-icon]').forEach((el) => {
    if (el.querySelector(':scope > svg.icon')) return;
    el.insertAdjacentHTML('afterbegin', icon(el.dataset.icon, Number(el.dataset.iconSize) || 18));
  });
}
