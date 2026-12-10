/**
 * Playback: one clock for every mode.
 *
 * Supports play, pause, loop, seek, nudge, speed control, and clean 'state' events
 * whenever playback starts, pauses, loops, or crosses the ended boundary.
 */

const MAX_FRAME_GAP = 100; // ms; avoids a huge jump after the tab was in the background

export class Playback {
  /**
   * @param {{onFrame: (timeMs: number) => void}} options
   */
  constructor({ onFrame }) {
    this.onFrame = onFrame;
    this.duration = 0;
    this.time = 0;
    this.speed = 1;
    this.loop = false;
    this.playing = false;
    this.listeners = new Map();
    this.raf = 0;
    this.last = 0;
    this.tick = this.tick.bind(this);
  }

  // ------------------------------------------------------------------ events

  /** Subscribe to 'time' | 'state' | 'speed' | 'load' | 'loop'. Returns an unsubscribe function. */
  on(event, fn) {
    if (!this.listeners.has(event)) this.listeners.set(event, new Set());
    this.listeners.get(event).add(fn);
    return () => this.listeners.get(event).delete(fn);
  }

  emit(event, payload) {
    const set = this.listeners.get(event);
    if (set) for (const fn of set) fn(payload, this);
  }

  // --------------------------------------------------------------- transport

  /** Fraction 0..1 through the drawing. */
  get progress() {
    return this.duration > 0 ? this.time / this.duration : 0;
  }

  get ended() {
    return this.duration > 0 && this.time >= this.duration;
  }

  setLoop(on) {
    const next = Boolean(on);
    if (this.loop === next) return;
    this.loop = next;
    this.emit('loop', this.loop);
  }

  /** Install a new drawing duration, keeping the same relative position. */
  load(duration, progress = 0) {
    this.pause();
    this.duration = Math.max(0, duration);
    this.time = Math.min(this.duration, Math.max(0, progress) * this.duration);
    this.emit('load', this.duration);
    this.frame();
  }

  play() {
    if (this.playing || this.duration <= 0) return;
    const restarted = this.ended;
    if (restarted) this.time = 0;
    this.playing = true;
    this.last = performance.now();
    if (restarted) this.frame();
    if (!this.playing) return; // a listener may have paused inside frame()
    this.raf = requestAnimationFrame(this.tick);
    this.emit('state', 'playing');
  }

  pause() {
    if (!this.playing) return;
    this.playing = false;
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.emit('state', 'paused');
  }

  toggle() {
    if (this.playing) this.pause();
    else this.play();
  }

  /** Jump to the start; keeps playing if it was playing. */
  restart({ autoplay = true } = {}) {
    const wasPlaying = this.playing;
    this.pause();
    this.time = 0;
    this.frame();
    if (autoplay || wasPlaying) this.play();
  }

  seek(timeMs) {
    const wasEnded = this.ended;
    this.time = Math.min(this.duration, Math.max(0, timeMs));
    this.last = performance.now();
    if (this.playing && this.ended && !this.loop) {
      this.playing = false;
      cancelAnimationFrame(this.raf);
      this.raf = 0;
      this.frame();
      this.emit('state', 'ended');
      return;
    }
    this.frame();
    if (!this.playing && wasEnded !== this.ended) {
      this.emit('state', this.ended ? 'ended' : 'paused');
    }
  }

  seekProgress(p) {
    this.seek(p * this.duration);
  }

  /** Move by a fraction of the drawing (negative = backwards). */
  nudge(fraction) {
    this.seek(this.time + fraction * this.duration);
  }

  setSpeed(speed) {
    this.speed = Math.min(64, Math.max(0.05, speed));
    this.emit('speed', this.speed);
  }

  // -------------------------------------------------------------------- loop

  tick(now) {
    if (!this.playing) return;
    const dt = Math.min(MAX_FRAME_GAP, Math.max(0, now - this.last));
    this.last = now;
    this.time += dt * this.speed;
    if (this.time >= this.duration) {
      if (this.loop && this.duration > 0) {
        this.time = this.time % this.duration;
      } else {
        this.time = this.duration;
        this.playing = false;
        this.raf = 0;
        this.frame();
        this.emit('state', 'ended');
        return;
      }
    }
    this.frame();
    if (this.playing) this.raf = requestAnimationFrame(this.tick);
  }

  frame() {
    this.onFrame(this.time);
    this.emit('time', this.time);
  }

  destroy() {
    this.pause();
    this.listeners.clear();
  }
}
