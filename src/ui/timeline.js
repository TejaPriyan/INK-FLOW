/**
 * Transport bar: play/pause, restart, loop, jump-to-end, timeline scrubber, and speed.
 * Fixes right-click scrubber freeze, updates Play/Replay cleanly on seek, and tears down listeners.
 */
import { icon } from './icons.js';

const formatTime = (ms) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

export const speedFromSlider = (v) => 2 ** Number(v);
export const formatSpeed = (s) => `${s >= 10 ? Math.round(s) : Number(s.toFixed(2))}×`;

/**
 * @param {object} els DOM elements: playBtn, restartBtn, loopBtn?, endBtn?, scrubber, curEl, totalEl, speedInput, speedOut
 * @param {import('../engine/playback.js').Playback} playback
 * @param {{onSpeed?: (sliderValue: number) => void, onLoop?: (loop: boolean) => void, onRestart?: () => void}} [hooks]
 */
export function createTimeline(els, playback, hooks = {}) {
  const { playBtn, restartBtn, loopBtn, endBtn, scrubber, curEl, totalEl, speedInput, speedOut } = els;
  const ac = new AbortController();
  const sig = { signal: ac.signal };

  let dragging = false;
  let resumeAfterDrag = false;
  let lastLabel = '';

  const setPlayIcon = (state) => {
    const playing = state === 'playing';
    playBtn.innerHTML = icon(playing ? 'pause' : 'play', 22);
    const label = playing ? 'Pause' : playback.ended ? 'Replay' : 'Play';
    playBtn.setAttribute('aria-label', label);
    playBtn.title = `${label} (Space)`;
  };

  const paintScrubber = () => {
    const p = playback.progress;
    if (!dragging) scrubber.value = String(Math.round(p * 1000));
    scrubber.style.setProperty('--pct', `${p * 100}%`);
    scrubber.style.setProperty('--pct-num', String(p));
    const cur = formatTime(playback.time);
    const label = `${cur} of ${formatTime(playback.duration)}`;
    if (label !== lastLabel) {
      lastLabel = label;
      curEl.textContent = cur;
      scrubber.setAttribute('aria-valuetext', label);
    }
  };

  const syncLoop = (on) => {
    if (!loopBtn) return;
    loopBtn.setAttribute('aria-pressed', String(Boolean(on)));
    loopBtn.title = on ? 'Loop playback: On (L)' : 'Loop playback: Off (L)';
  };

  playBtn.addEventListener('click', () => playback.toggle(), sig);
  restartBtn.addEventListener('click', () => (hooks.onRestart ? hooks.onRestart() : playback.restart()), sig);
  if (loopBtn) {
    loopBtn.addEventListener('click', () => {
      playback.setLoop(!playback.loop);
      if (hooks.onLoop) hooks.onLoop(playback.loop);
    }, sig);
  }
  if (endBtn) {
    endBtn.addEventListener('click', () => {
      playback.pause();
      playback.seek(playback.duration);
    }, sig);
  }

  const endDrag = () => {
    if (!dragging) return;
    dragging = false;
    window.removeEventListener('pointerup', endDrag);
    window.removeEventListener('pointercancel', endDrag);
    if (resumeAfterDrag && !playback.ended) playback.play();
    resumeAfterDrag = false;
  };
  scrubber.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || scrubber.disabled) return;
    dragging = true;
    resumeAfterDrag = playback.playing;
    playback.pause();
    window.addEventListener('pointerup', endDrag);
    window.addEventListener('pointercancel', endDrag);
  }, sig);
  scrubber.addEventListener('input', () => playback.seekProgress(Number(scrubber.value) / 1000), sig);

  const applySpeed = () => {
    const s = speedFromSlider(speedInput.value);
    playback.setSpeed(s);
    speedOut.textContent = formatSpeed(s);
    const min = Number(speedInput.min);
    const max = Number(speedInput.max);
    const frac = (Number(speedInput.value) - min) / (max - min);
    speedInput.style.setProperty('--pct', `${frac * 100}%`);
    speedInput.style.setProperty('--pct-num', String(frac));
    speedInput.setAttribute('aria-valuetext', formatSpeed(s));
  };
  speedInput.addEventListener('input', () => {
    applySpeed();
    if (hooks.onSpeed) hooks.onSpeed(Number(speedInput.value));
  }, sig);

  const offState = playback.on('state', setPlayIcon);
  const offTime = playback.on('time', paintScrubber);
  const offLoop = playback.on('loop', syncLoop);
  const offLoad = playback.on('load', (duration) => {
    totalEl.textContent = formatTime(duration);
    scrubber.disabled = duration <= 0;
    playBtn.disabled = duration <= 0;
    if (endBtn) endBtn.disabled = duration <= 0;
    lastLabel = '';
    setPlayIcon(playback.playing ? 'playing' : 'paused');
  });

  setPlayIcon('paused');
  syncLoop(playback.loop);

  return {
    setSpeedSlider(value) {
      speedInput.value = String(value);
      applySpeed();
    },
    setLoop(on) {
      playback.setLoop(on);
      syncLoop(on);
    },
    setDisabled(disabled) {
      const empty = playback.duration <= 0;
      playBtn.disabled = disabled || empty;
      scrubber.disabled = disabled || empty;
      restartBtn.disabled = disabled;
      speedInput.disabled = disabled;
      if (loopBtn) loopBtn.disabled = disabled;
      if (endBtn) endBtn.disabled = disabled || empty;
    },
    destroy() {
      endDrag();
      ac.abort();
      offState();
      offTime();
      offLoop();
      offLoad();
    },
  };
}
