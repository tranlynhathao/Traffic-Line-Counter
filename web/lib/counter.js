// Counts tracks that cross a line, per direction and per class.

const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

/** True when segment p-q meets segment a-b. */
export function intersects(p, q, a, b) {
  return cross(a, b, p) * cross(a, b, q) <= 0 && cross(p, q, a) * cross(p, q, b) <= 0;
}

/** Media time at which the way from one point to the next met the line. */
function meeting(from, to, a, b) {
  const [d0, d1] = [cross(a, b, from.point), cross(a, b, to.point)];
  return from.t + ((to.t - from.t) * d0) / (d0 - d1);
}

export class LineCounter {
  /**
   * @param {number[]} a start of the line in pixels
   * @param {number[]} b end of the line in pixels
   * @param {number} margin share of the box height a vehicle must clear on the other side.
   *   A box that trembles on the line would otherwise be counted again and again.
   */
  constructor(a, b, margin = 0.15) {
    this.a = a;
    this.b = b;
    this.margin = margin;
    this.reset();
  }

  reset() {
    this.settled = new Map(); // track id -> last point clearly on one side
    this.latest = new Map(); // track id -> point in the frame before
    this.met = new Map(); // track id -> when it last touched the line
    this.events = [];
    this.counted = new Set();
  }

  /** After a jump in the video: forget where vehicles were and any count later than t. */
  rewind(t) {
    const events = this.events.filter((e) => e.t <= t);
    this.reset();
    this.events = events;
  }

  /** Call once per processed frame; returns the crossings that happened in it. */
  update(tracks, t) {
    const length = Math.hypot(this.b[0] - this.a[0], this.b[1] - this.a[1]) || 1;
    const fresh = [];
    for (const track of tracks) {
      const [cx, cy, , h] = track.box;
      const point = [cx, cy + h / 2]; // where the vehicle touches the road
      const distance = cross(this.a, this.b, point) / length;
      const now = { point, t };
      const before = this.latest.get(track.id);
      this.latest.set(track.id, now);
      if (before && cross(this.a, this.b, before.point) * distance < 0)
        this.met.set(track.id, meeting(before, now, this.a, this.b));
      if (Math.abs(distance) < this.margin * h) continue;
      const side = Math.sign(distance);
      const last = this.settled.get(track.id);
      this.settled.set(track.id, { side, point });
      if (!last || last.side === side) continue;
      if (!intersects(last.point, point, this.a, this.b)) continue; // passed beside the line
      const direction = side > 0 ? "forward" : "backward";
      const key = `${track.id}:${direction}`;
      if (this.counted.has(key)) continue;
      this.counted.add(key);
      // The count waits until the vehicle is clear of the line, the time noted does not.
      fresh.push({ t: this.met.get(track.id) ?? t, id: track.id, label: track.label, direction });
    }
    this.events.push(...fresh);
    return fresh;
  }

  totals() {
    const out = { forward: {}, backward: {} };
    for (const e of this.events) out[e.direction][e.label] = (out[e.direction][e.label] ?? 0) + 1;
    return out;
  }
}
