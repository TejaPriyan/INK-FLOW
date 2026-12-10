/**
 * Global keyboard shortcuts:
 *   Space        play / pause
 *   R            restart
 *   L            toggle loop playback
 *   End          jump to finished drawing
 *   Left / Right scrub (Shift = bigger steps)
 *   1 - 6        switch mode
 *   C (hold)     compare with original photo
 *   0            reset stage zoom
 *   F            toggle theater view
 *   P            toggle pen / hand cursor
 *
 * Never fires while typing, inside open modals/export popover/mobile sheet, or on key-repeat
 * for discrete toggles.
 */
const TEXT_INPUTS = new Set(['text', 'search', 'email', 'url', 'number', 'password', 'tel']);

function isTyping(target) {
  if (!target || !target.tagName) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return tag === 'INPUT' && TEXT_INPUTS.has((target.type || 'text').toLowerCase());
}

function hasBlockingOverlay() {
  if (typeof document === 'undefined') return false;
  if (document.querySelector('dialog[open]')) return true;
  const pop = document.getElementById('export-pop');
  if (pop && !pop.hidden) return true;
  if (document.body && document.body.classList.contains('drawer-open')) return true;
  return false;
}

export function installShortcuts({
  playback,
  modeCount,
  selectModeByIndex,
  restart,
  isLocked,
  toggleLoop,
  setCompare,
  resetZoom,
  toggleTheater,
  togglePen,
}) {
  let comparing = false;

  const onKeyDown = (e) => {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
    if (isLocked() || hasBlockingOverlay()) return;
    const target = e.target;
    if (isTyping(target)) return;
    const tag = target && target.tagName;
    const onRange = tag === 'INPUT' && target.type === 'range';
    const onTab = target && target.getAttribute && target.getAttribute('role') === 'tab';
    const onControl = tag === 'BUTTON' || tag === 'A' || tag === 'SUMMARY' || (tag === 'INPUT' && target.type !== 'range');

    switch (e.key) {
      case ' ':
        if (onControl || e.repeat) return;
        e.preventDefault();
        playback.toggle();
        break;
      case 'r':
      case 'R':
        if (e.repeat) return;
        e.preventDefault();
        restart();
        break;
      case 'l':
      case 'L':
        if (e.repeat || !toggleLoop) return;
        e.preventDefault();
        toggleLoop();
        break;
      case 'c':
      case 'C':
        if (!setCompare) return;
        e.preventDefault();
        if (!comparing) {
          comparing = true;
          setCompare(true);
        }
        break;
      case '0':
        if (e.repeat || !resetZoom) return;
        e.preventDefault();
        resetZoom();
        break;
      case 'f':
      case 'F':
        if (e.repeat || !toggleTheater) return;
        e.preventDefault();
        toggleTheater();
        break;
      case 'p':
      case 'P':
        if (e.repeat || !togglePen) return;
        e.preventDefault();
        togglePen();
        break;
      case 'End':
        if (onRange || onTab || e.repeat) return;
        e.preventDefault();
        playback.pause();
        playback.seek(playback.duration);
        break;
      case 'ArrowLeft':
      case 'ArrowRight': {
        if (onRange || onTab) return;
        e.preventDefault();
        const step = (e.shiftKey ? 0.05 : 0.01) * (e.key === 'ArrowLeft' ? -1 : 1);
        playback.pause();
        playback.nudge(step);
        break;
      }
      default: {
        if (!e.repeat && e.key >= '1' && e.key <= '9') {
          const index = Number(e.key) - 1;
          if (index < modeCount) {
            e.preventDefault();
            selectModeByIndex(index);
          }
        }
      }
    }
  };

  const stopCompare = () => {
    if (!comparing) return;
    comparing = false;
    if (setCompare) setCompare(false);
  };
  const onKeyUp = (e) => {
    if (e.key === 'c' || e.key === 'C') stopCompare();
  };

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', stopCompare);
  return () => {
    stopCompare();
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
    window.removeEventListener('blur', stopCompare);
  };
}
