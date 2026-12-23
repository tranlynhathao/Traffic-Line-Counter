// Keeps the video from running ahead of the detector. The playback rate follows the measured
// time per frame; when one frame takes longer than that, the video stands still until it is done.

const RECENT = 12; // frames the rate is based on
const SLOWEST = 0.1; // browsers refuse much lower rates; below this the video stops and goes

export class Pace {
  /** @param {number} step longest gap wanted between two examined moments, in seconds of video */
  constructor(step = 0.14) {
    this.step = step;
    this.reset();
  }

  /** Another detector or another video. */
  reset() {
    this.cycles = []; // milliseconds from asking for a frame to having used its result
    this.restart();
  }

  /** The same video from the start. */
  restart() {
    this.unseen = 0; // seconds of video that passed in gaps too long to follow a vehicle
    this.jump();
  }

  /** The video was moved: the next gap means nothing. */
  jump() {
    this.asked = null;
    this.last = null;
  }

  ask(t, now) {
    this.asked = t;
    this.began = now;
  }

  done(t, now) {
    this.cycles = [...this.cycles.slice(1 - RECENT), now - this.began];
    const gap = this.last === null ? 0 : t - this.last;
    if (gap > 2 * this.step) this.unseen += gap;
    this.last = t;
  }

  /** True when the video has to wait for the frame being examined. */
  ahead(t) {
    return this.asked !== null && t - this.asked >= 0.8 * this.step;
  }

  /** Median time per frame in milliseconds. */
  get cycle() {
    return this.#rank(0.5);
  }

  /** Playback rate at which a slow frame, not just the usual one, stays within the step. */
  get rate() {
    const slow = this.#rank(0.75);
    if (!slow) return 1;
    return Math.min(1, Math.max(SLOWEST, (0.7 * this.step * 1000) / slow));
  }

  #rank(share) {
    const sorted = [...this.cycles].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length * share)] ?? 0;
  }
}
