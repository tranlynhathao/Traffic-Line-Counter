// Multi-object tracking in the ByteTrack style, with time in seconds instead of frames.
// A browser skips frames when the GPU is busy, so the motion model must not assume a
// fixed frame interval.

const FPS = 30; // the published ByteTrack noise values are per frame at about 30 fps
const POS = 1 / 20;
const VEL = (1 / 160) * FPS;

export const DEFAULTS = {
  high: 0.45, // detections above this may start or continue a track
  low: 0.1, // weaker ones may only continue a track, which keeps occluded vehicles
  minIou: 0.2,
  minIouLow: 0.4,
  buffer: 0.3, // boxes grow by this share before matching; small fast motorbikes need it
  minHits: 3,
  maxLost: 1.0, // seconds a track survives without a detection
};

/** Minimum-cost assignment (Hungarian method); returns the column of each row, or -1. */
export function assign(cost) {
  const rows = cost.length;
  if (!rows) return [];
  const cols = cost[0].length;
  if (!cols) return new Array(rows).fill(-1);
  if (rows > cols) {
    const flipped = assign(Array.from({ length: cols }, (_, c) => cost.map((r) => r[c])));
    const out = new Array(rows).fill(-1);
    flipped.forEach((r, c) => {
      if (r >= 0) out[r] = c;
    });
    return out;
  }
  const u = new Float64Array(rows + 1);
  const v = new Float64Array(cols + 1);
  const match = new Int32Array(cols + 1);
  const way = new Int32Array(cols + 1);
  for (let i = 1; i <= rows; i++) {
    match[0] = i;
    let j0 = 0;
    const min = new Float64Array(cols + 1).fill(Infinity);
    const used = new Uint8Array(cols + 1);
    do {
      used[j0] = 1;
      const i0 = match[j0];
      let delta = Infinity;
      let j1 = 0;
      for (let j = 1; j <= cols; j++) {
        if (used[j]) continue;
        const cur = cost[i0 - 1][j - 1] - u[i0] - v[j];
        if (cur < min[j]) {
          min[j] = cur;
          way[j] = j0;
        }
        if (min[j] < delta) {
          delta = min[j];
          j1 = j;
        }
      }
      for (let j = 0; j <= cols; j++) {
        if (used[j]) {
          u[match[j]] += delta;
          v[j] -= delta;
        } else min[j] -= delta;
      }
      j0 = j1;
    } while (match[j0] !== 0);
    do {
      const j1 = way[j0];
      match[j0] = match[j1];
      j0 = j1;
    } while (j0);
  }
  const out = new Array(rows).fill(-1);
  for (let j = 1; j <= cols; j++) if (match[j]) out[match[j] - 1] = j - 1;
  return out;
}

/** IoU of two [cx, cy, w, h] boxes after growing both by `buffer` on every side. */
export function bufferedIou(a, b, buffer = 0) {
  const g = 1 + 2 * buffer;
  const [aw, ah, bw, bh] = [a[2] * g, a[3] * g, b[2] * g, b[3] * g];
  const w = Math.min(a[0] + aw / 2, b[0] + bw / 2) - Math.max(a[0] - aw / 2, b[0] - bw / 2);
  const h = Math.min(a[1] + ah / 2, b[1] + bh / 2) - Math.max(a[1] - ah / 2, b[1] - bh / 2);
  if (w <= 0 || h <= 0) return 0;
  const inter = w * h;
  return inter / (aw * ah + bw * bh - inter);
}

class Track {
  constructor(id, det, t) {
    this.id = id;
    this.box = det.box.slice(); // cx, cy, w, h in pixels
    this.vel = [0, 0, 0, 0]; // pixels per second
    const s = det.box[3];
    this.p = [0, 1, 2, 3].map(() => [(2 * POS * s) ** 2, 0, (10 * VEL * s) ** 2]);
    this.votes = {};
    this.hits = 0;
    this.confirmed = false;
    this.start = t;
    this.accept(det, t);
  }

  accept(det, t) {
    this.votes[det.label] = (this.votes[det.label] ?? 0) + det.score;
    this.score = det.score;
    this.hits += 1;
    this.seen = t;
  }

  /** The class with the most summed confidence, so one bad frame cannot rename a vehicle. */
  get label() {
    return Object.entries(this.votes).reduce((a, b) => (b[1] > a[1] ? b : a))[0];
  }

  predict(dt) {
    const s = this.box[3];
    const steps = dt * FPS;
    const qp = (POS * s) ** 2 * steps;
    const qv = (VEL * s) ** 2 * steps;
    for (let i = 0; i < 4; i++) {
      const [a, b, c] = this.p[i];
      // Size is not extrapolated: a half-hidden vehicle would keep shrinking.
      const move = i < 2 ? dt : 0;
      this.box[i] += this.vel[i] * move;
      this.p[i] = [a + 2 * move * b + move * move * c + qp, b + move * c, c + qv];
    }
  }

  correct(det, t) {
    const r = (POS * this.box[3]) ** 2;
    for (let i = 0; i < 4; i++) {
      const [a, b, c] = this.p[i];
      const k0 = a / (a + r);
      const k1 = b / (a + r);
      const gap = det.box[i] - this.box[i];
      this.box[i] += k0 * gap;
      this.vel[i] += k1 * gap;
      this.p[i] = [(1 - k0) * a, (1 - k0) * b, c - k1 * b];
    }
    this.accept(det, t);
  }
}

export class Tracker {
  constructor(options = {}) {
    this.opt = { ...DEFAULTS, ...options };
    this.reset();
  }

  /** Drop every track. Numbers are not used again, so older counts keep their meaning. */
  reset() {
    this.tracks = [];
    this.next ??= 1;
    this.time = null;
  }

  match(tracks, dets, minIou, buffer) {
    const free = new Set(dets.keys());
    const left = [];
    if (tracks.length && dets.length) {
      const iou = tracks.map((t) => dets.map((d) => bufferedIou(t.box, d.box, buffer)));
      const pick = assign(iou.map((row) => row.map((v) => (v >= minIou ? 1 - v : 2))));
      tracks.forEach((track, i) => {
        const j = pick[i];
        if (j >= 0 && iou[i][j] >= minIou) {
          track.correct(dets[j], this.time);
          free.delete(j);
        } else left.push(track);
      });
    } else left.push(...tracks);
    return { left, free: [...free].map((j) => dets[j]) };
  }

  /**
   * @param {{box:number[], score:number, label:string}[]} dets boxes as cx, cy, w, h in pixels
   * @param {number} t media time in seconds
   * @returns {Track[]} confirmed tracks seen in this frame
   */
  update(dets, t) {
    if (this.time !== null && t < this.time) this.reset(); // the video was rewound
    const dt = this.time === null ? 0 : t - this.time;
    this.time = t;
    const { high, low, minIou, minIouLow, buffer, minHits, maxLost } = this.opt;
    this.tracks.forEach((k) => k.predict(dt));

    const strong = dets.filter((d) => d.score >= high);
    const weak = dets.filter((d) => d.score >= low && d.score < high);
    const first = this.match(this.tracks, strong, minIou, buffer);
    // A weak box may continue a track that was just seen, never revive an old one.
    const recent = first.left.filter((k) => k.confirmed && t - k.seen <= dt * 1.5 + 1e-6);
    this.match(recent, weak, minIouLow, buffer);

    for (const d of first.free) this.tracks.push(new Track(this.next++, d, t));
    for (const k of this.tracks) if (k.hits >= minHits) k.confirmed = true;
    this.tracks = this.tracks.filter((k) => (k.confirmed ? t - k.seen <= maxLost : k.seen === t));
    return this.tracks.filter((k) => k.confirmed && k.seen === t);
  }
}
