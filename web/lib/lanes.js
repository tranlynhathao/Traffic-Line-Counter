// The road below the video: every counted vehicle is cut out of the frame it was counted in and
// drives into the lane of its kind, so that a count is a queue one can look at.

import { GROUPS } from "./boxes.js";

const ALWAYS = ["two-wheeler", "car", "bus", "truck"];
const SHOWN = 60; // vehicles in a lane at most; older ones only stay in its number
const TALL = 144; // pixels of a kept picture

/** The part of a w-by-h frame around a box, with a little road: [x, y, width, height]. */
export function cutout([cx, cy, bw, bh], w, h, road = 0.05) {
  const x = Math.max(0, cx - bw * (0.5 + road));
  const y = Math.max(0, cy - bh * (0.5 + road));
  return [x, y, Math.min(w, cx + bw * (0.5 + road)) - x, Math.min(h, cy + bh * (0.5 + road)) - y];
}

/** Left edges of a queue of vehicles; they move together, then overlap, when the lane is full. */
export function queue(widths, room, gap = 5) {
  const sum = widths.reduce((a, b) => a + b, 0);
  const step = widths.length > 1 ? Math.min(gap, (room - sum) / (widths.length - 1)) : gap;
  let x = 0;
  return widths.map((w) => {
    const at = x;
    x += w + step;
    return at;
  });
}

export class Lanes {
  /**
   * @param {HTMLElement} root
   * @param {{ name: (group: string) => string, tell: (v: object) => string, pick: (v: object) => void }} page
   */
  constructor(root, page) {
    this.page = page;
    this.all = [];
    this.lanes = new Map(
      GROUPS.map((group) => {
        const [lane, paint, number, name, row] = ["div", "p", "b", "span", "div"].map((tag) => document.createElement(tag));
        lane.className = "lane";
        paint.className = "paint";
        row.className = "queue";
        paint.append(number, " ", name);
        lane.append(paint, row);
        root.append(lane);
        return [group, { lane, number, name, row }];
      }),
    );
    this.calm = matchMedia("(prefers-reduced-motion: reduce)");
    new ResizeObserver(() => this.park()).observe(root);
    this.translate();
  }

  translate() {
    for (const [group, { name }] of this.lanes) name.textContent = this.page.name(group);
    for (const v of this.all) v.el?.setAttribute("aria-label", this.page.tell(v));
    this.count();
  }

  /**
   * @param {object} v { label, t, ... } the counted vehicle
   * @param {HTMLVideoElement} video showing the vehicle
   * @param {number[]} box where it is in the video
   */
  add(v, video, box) {
    const cut = cutout(box, video.videoWidth, video.videoHeight);
    const picture = document.createElement("canvas");
    picture.height = TALL;
    picture.width = Math.max(1, Math.round((TALL * cut[2]) / cut[3]));
    picture.getContext("2d").drawImage(video, ...cut, 0, 0, picture.width, TALL);
    const el = document.createElement("button");
    el.type = "button";
    el.className = "vehicle";
    el.append(picture);
    el.addEventListener("click", () => this.page.pick(v));
    v.el = el;
    v.shape = picture.width / TALL;
    el.setAttribute("aria-label", this.page.tell(v));
    this.all.push(v);
    this.count();
    this.lanes.get(v.label).row.append(el);
    this.park();
    if (this.calm.matches || document.hidden) return;
    const frame = video.getBoundingClientRect();
    const scale = frame.width / video.videoWidth;
    const to = el.getBoundingClientRect();
    const dx = frame.left + (cut[0] + cut[2] / 2) * scale - (to.left + to.width / 2);
    const dy = frame.top + (cut[1] + cut[3] / 2) * scale - (to.top + to.height / 2);
    const [down, along] = [420, Math.min(900, 260 + Math.abs(dx) * 0.55)];
    el.animate(
      [
        { transform: `translate(${dx}px, ${dy}px) scale(${(cut[3] * scale) / to.height})`, easing: "cubic-bezier(.5,0,.8,.6)" },
        { transform: `translate(${dx}px, 0) scale(1)`, offset: down / (down + along), easing: "cubic-bezier(.2,.5,.2,1)" },
        { transform: "none" },
      ],
      { duration: down + along },
    );
    el.animate([{ boxShadow: "0 0 0 3px #ffd21f" }, { boxShadow: "0 0 0 3px #ffd21f", offset: 0.6 }, { boxShadow: "0 0 0 3px #ffd21f00" }], down + along + 300);
  }

  /** Forget the vehicles for which `test` is false. */
  keep(test) {
    this.all = this.all.filter((v) => test(v) || v.el?.remove());
    this.count();
    this.park();
  }

  /** Mark vehicles the reference count does not have. */
  mark(test, text) {
    for (const v of this.all) if (test(v) && v.el) v.el.dataset.extra = text;
  }

  of(group) {
    return this.all.filter((v) => v.label === group);
  }

  count() {
    for (const [group, { lane, number }] of this.lanes) {
      const n = this.of(group).length;
      number.textContent = n;
      lane.hidden = !n && !ALWAYS.includes(group);
    }
  }

  /** Line the vehicles up from the left. */
  park() {
    for (const [group, { row }] of this.lanes) {
      const mine = this.of(group);
      for (const old of mine.slice(0, -SHOWN)) old.el = old.el?.remove() ?? null;
      const here = mine.slice(-SHOWN);
      const widths = here.map((v) => v.shape * row.clientHeight);
      queue(widths, row.clientWidth).forEach((x, i) => (here[i].el.style.translate = `${x.toFixed(1)}px 0`));
    }
  }
}
