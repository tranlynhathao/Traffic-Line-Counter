// Counting error of a detector on the clips with a reference count, using the page's own tracker.
//
//   node eval/count.mjs <detections folder> [tuning | final] [frames per second] [result.json]
//
// Crossings are matched one to one in time, so a missed vehicle and a false one do not
// cancel out as they would in a plain total.

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { LineCounter } from "../web/lib/counter.js";
import { compare } from "../web/lib/score.js";
import { Tracker } from "../web/lib/tracker.js";

const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url)));

/** Run tracker and counters over stored detections at a reduced frame rate. */
export function crossings(record, lines, rate = record.fps) {
  const [w, h] = record.size;
  const tracker = new Tracker();
  const counters = Object.entries(lines).map(([name, l]) => [name, new LineCounter(l.a, l.b)]);
  let due = 0;
  record.frames.forEach((frame, n) => {
    const t = n / record.fps;
    if (t + 1e-6 < due) return;
    due += 1 / rate;
    const dets = frame.map(([cx, cy, bw, bh, score, group]) => ({
      box: [cx * w, cy * h, bw * w, bh * h],
      score,
      label: record.groups[group],
    }));
    const tracks = tracker.update(dets, t);
    for (const [, counter] of counters) counter.update(tracks, t);
  });
  return Object.fromEntries(counters.map(([name, counter]) => [name, counter.events]));
}

if (process.argv[1] === new URL(import.meta.url).pathname) {
  const [folder, set = "tuning", rate, out] = process.argv.slice(2);
  const lines = read("lines.json");
  const truth = read("truth.json");
  const models = readdirSync(folder).filter((m) => !m.startsWith("."));
  const rows = [];
  for (const model of models) {
    const sum = { truth: 0, counted: 0, hit: 0, right: 0 };
    const parts = [];
    for (const clip of truth[set]) {
      const path = `${folder}/${model}/${clip}.json`;
      if (!existsSync(path)) continue;
      const record = JSON.parse(readFileSync(path));
      const found = crossings(record, lines[clip], rate ? Number(rate) : record.fps);
      for (const [name, want] of Object.entries(truth[clip])) {
        const s = compare(found[name], want);
        for (const k in sum) sum[k] += s[k];
        parts.push(`${name} ${s.counted}/${s.truth} (${s.hit} matched)`);
        const vehicles = want.events.map((e) => [e[1], !s.missed.includes(e)]);
        rows.push({ model, clip, line: name, vehicles, right: s.right, extra: s.extra.length });
      }
    }
    const extra = sum.counted - sum.hit;
    console.log(
      `${model.padEnd(16)} matched ${sum.hit}/${sum.truth}, missed ${sum.truth - sum.hit}, ` +
        `extra ${extra}, right class ${sum.right} | ${parts.join("; ")}`,
    );
  }
  if (out) writeFileSync(out, JSON.stringify({ set, fps: rate ? Number(rate) : null, rows }) + "\n");
}
