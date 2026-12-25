// The picture a counting line leaves behind: one thin slice of road per video frame, laid out
// along the time axis. Every vehicle that crosses the line appears once, at its own moment.

const WINDOW = 40; // seconds shown at most; longer videos and cameras scroll
const SLIT = 3; // video pixels under the line that each frame contributes at most
const APART = 0.4; // seconds off the line after which touching it again is a new passage
const HEADROOM = 0.17; // share of the picture height shown above an upright line

export class Strip {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {{a:number[], b:number[]}} line in video pixels
   */
  constructor(canvas, line) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.film = document.createElement("canvas");
    this.line = line;
    this.foot = 0; // height of the time scale under the picture, in canvas pixels
    this.reset(WINDOW);
  }

  /** @param {number} duration length of the video in seconds, Infinity for a camera */
  reset(duration) {
    this.span = Math.min(duration || WINDOW, WINDOW);
    this.scrolls = !(duration <= WINDOW);
    this.film.width = Math.max(1, this.canvas.width);
    this.film.height = Math.max(1, this.canvas.height - this.foot);
    this.time = null;
    this.start = 0; // media time at the left edge
  }

  /** Length of road on the film: a line lies on the ground, but vehicles rise above it. */
  static reach({ a, b }, height) {
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return length + (Math.abs(b[1] - a[1]) / length) * HEADROOM * height;
  }

  get rate() {
    return this.film.width / this.span; // film pixels per second
  }

  x(t) {
    return (t - this.start) * this.rate;
  }

  /** The same on the visible canvas, whose size may have changed since. */
  seen(t) {
    return (this.x(t) * this.canvas.width) / this.film.width;
  }

  /** Add the slice of road under the line as it looks at media time t. */
  push(video, t) {
    const film = this.film.getContext("2d");
    if (this.time === null || t < this.time || t - this.time > 1) this.time = t - 1 / 30;
    if (this.scrolls && this.x(t) > this.film.width) {
      const shift = Math.ceil(this.film.width * 0.25);
      film.globalCompositeOperation = "copy";
      film.drawImage(this.film, -shift, 0);
      film.globalCompositeOperation = "source-over";
      this.start += shift / this.rate;
    }
    const from = Math.floor(this.x(this.time));
    const width = Math.max(1, Math.ceil(this.x(t)) - from);
    const { a, b } = this.line;
    const height = video.videoHeight;
    // Turn the picture so that the line stands upright, its lower end at the bottom.
    const [foot, top] = a[1] >= b[1] ? [a, b] : [b, a];
    const scale = this.film.height / Strip.reach(this.line, height);
    const turn = -Math.PI / 2 - Math.atan2(top[1] - foot[1], top[0] - foot[0]);
    film.save();
    film.beginPath();
    film.rect(from, 0, width, this.film.height);
    film.clip();
    film.translate(from + width / 2, this.film.height);
    // After skipped frames the slit is stretched: a wider slice would repeat parts of vehicles.
    film.scale(Math.max(scale, width / SLIT), scale);
    film.rotate(turn);
    film.translate(-foot[0], -foot[1]);
    film.drawImage(video, 0, 0);
    film.restore();
    this.time = t;
  }

  /**
   * Follow a vehicle while its box lies across the line, so that its picture can be framed.
   *
   * @param {Map<number, object>} passes track id -> { t0, t1, low, high }, updated in place
   */
  static follow(passes, tracks, line, t, height) {
    const [foot, top] = line.a[1] >= line.b[1] ? [line.a, line.b] : [line.b, line.a];
    const [dx, dy] = [top[0] - foot[0], top[1] - foot[1]];
    const length = Math.hypot(dx, dy) || 1;
    const shown = Strip.reach(line, height);
    for (const { id, box } of tracks) {
      const [cx, cy, w, h] = box;
      const across = Math.abs((cy - foot[1]) * dx - (cx - foot[0]) * dy) / length;
      if (across > (Math.abs(dy) * w + Math.abs(dx) * h) / 2 / length) continue;
      const middle = ((cx - foot[0]) * dx + (cy - foot[1]) * dy) / length / shown;
      const half = (Math.abs(dx) * w + Math.abs(dy) * h) / 2 / length / shown;
      const [low, high] = [Math.max(0, middle - half), Math.min(1, middle + half)];
      const pass = passes.get(id);
      if (!pass || t - pass.t1 > APART) passes.set(id, { t0: t, t1: t, low, high });
      else {
        pass.t1 = t;
        pass.low = Math.min(pass.low, low);
        pass.high = Math.max(pass.high, high);
      }
    }
  }

  draw() {
    const { width, height } = this.canvas;
    this.ctx.clearRect(0, 0, width, height);
    this.ctx.drawImage(this.film, 0, 0, width, height - this.foot);
  }
}
