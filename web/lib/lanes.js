// The list beside the video: every counted vehicle with its picture, cut out of the frame it was
// counted in, so that a count can be checked by looking at it.

const TALL = 96; // pixels of a kept picture
const WIDE = 144;

/** The part of a w-by-h frame around a box, with a little road: [x, y, width, height]. */
export function cutout([cx, cy, bw, bh], w, h, road = 0.05) {
  const x = Math.max(0, cx - bw * (0.5 + road));
  const y = Math.max(0, cy - bh * (0.5 + road));
  return [x, y, Math.min(w, cx + bw * (0.5 + road)) - x, Math.min(h, cy + bh * (0.5 + road)) - y];
}

/** Where a picture of w by h sits in a room of W by H when all of it is to be seen: [x, y, width, height]. */
export function inside(w, h, W, H) {
  const k = Math.min(W / w, H / h);
  return [(W - w * k) / 2, (H - h * k) / 2, w * k, h * k];
}

const el = (tag, className, ...children) => {
  const out = document.createElement(tag);
  if (className) out.className = className;
  out.append(...children);
  return out;
};

export class Log {
  /**
   * @param {HTMLElement} root the list
   * @param {{ kind: (v: object) => string, way: (v: object) => string, pick: (v: object) => void }} page
   */
  constructor(root, page) {
    this.root = root;
    this.page = page;
    this.all = [];
    this.only = null;
  }

  /**
   * @param {object} v { label, t, line, direction, n } the counted vehicle, or one that was missed
   * @param {HTMLVideoElement} [video] showing the vehicle
   * @param {number[]} [box] where it is in the video
   */
  add(v, video, box) {
    const picture = el("canvas");
    [picture.width, picture.height] = [WIDE, TALL];
    if (box) {
      const cut = cutout(box, video.videoWidth, video.videoHeight);
      picture.getContext("2d").drawImage(video, ...cut, ...inside(cut[2], cut[3], WIDE, TALL));
    }
    const name = v.n ? `${v.line.name}${v.n}` : v.line.name;
    const words = el("span", "words", el("b", "", this.page.kind(v)), " ", el("span", "", this.page.way(v)));
    const button = el("button", "", picture, el("span", "name", name), words, " ", el("time", "", `${v.t.toFixed(1)} s`));
    button.type = "button";
    button.addEventListener("click", () => {
      this.current?.removeAttribute("aria-current");
      this.current = button;
      button.setAttribute("aria-current", "true");
      this.page.pick(v);
    });
    v.item = el("li", box ? "" : "missed", button);
    if (!box) this.note(v, "missed");
    // The newest is on top; a vehicle found missing later goes to its own moment.
    const at = this.all.findIndex((other) => other.t > v.t);
    if (at < 0) this.all.push(v);
    else this.all.splice(at, 0, v);
    const after = this.all[this.all.indexOf(v) - 1]?.item;
    if (after) after.before(v.item);
    else this.root.append(v.item);
    v.item.hidden = Boolean(this.only && !this.only(v));
  }

  note(v, text) {
    v.item.dataset.note = text;
    v.item.querySelector(".words b").after(el("em", "", text));
  }

  /** Mark vehicles the reference count does not have. */
  mark(test, text) {
    for (const v of this.all) if (test(v) && !v.item.dataset.note) this.note(v, text);
  }

  /** Forget the vehicles for which `test` is false. */
  keep(test) {
    this.all = this.all.filter((v) => test(v) || v.item.remove());
  }

  /** Show only some of the vehicles; null shows all. */
  filter(test) {
    this.only = test;
    for (const v of this.all) v.item.hidden = Boolean(test && !test(v));
  }

  get shown() {
    return this.all.filter((v) => !v.item.hidden).length;
  }
}
