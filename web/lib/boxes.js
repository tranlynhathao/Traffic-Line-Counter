// Turns raw detector output into one box per vehicle. Mirrors pick() in scripts/detect_clip.py.

export const GROUPS = ["two-wheeler", "bicycle", "car", "bus", "truck", "three-wheeler"];

function overlap(a, b) {
  const w = Math.min(a[0] + a[2] / 2, b[0] + b[2] / 2) - Math.max(a[0] - a[2] / 2, b[0] - b[2] / 2);
  const h = Math.min(a[1] + a[3] / 2, b[1] + b[3] / 2) - Math.max(a[1] - a[3] / 2, b[1] - b[3] / 2);
  if (w <= 0 || h <= 0) return 0;
  return (w * h) / (a[2] * a[3] + b[2] * b[3] - w * h);
}

/**
 * @param {Float32Array} logits queries x groups
 * @param {Float32Array} boxes queries x (cx, cy, w, h), as shares of the frame
 * @param {number} width frame width in pixels
 * @param {number} height frame height in pixels
 * @returns {{box:number[], score:number, label:string}[]} boxes in pixels, best first
 */
export function pick(logits, boxes, width, height, { floor = 0.1, nms = 0.7 } = {}) {
  const groups = GROUPS.length;
  const found = [];
  for (let q = 0; q < boxes.length / 4; q++) {
    let best = 0;
    for (let g = 1; g < groups; g++) if (logits[q * groups + g] > logits[q * groups + best]) best = g;
    const score = 1 / (1 + Math.exp(-logits[q * groups + best]));
    if (score < floor) continue;
    found.push({ share: boxes.slice(q * 4, q * 4 + 4), score, label: GROUPS[best] });
  }
  found.sort((a, b) => b.score - a.score);
  // Suppression runs across groups: a van seen as car and truck must stay one vehicle.
  const kept = [];
  for (const d of found) if (kept.every((k) => overlap(k.share, d.share) <= nms)) kept.push(d);
  return kept.map(({ share: [cx, cy, w, h], score, label }) => ({
    box: [cx * width, cy * height, w * width, h * height],
    score,
    label,
  }));
}
