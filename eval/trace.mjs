// Lists every automatic crossing of one clip next to the reference count, to see what went wrong.
//
//   node eval/trace.mjs <detections.json> [frames per second]

import { readFileSync } from "node:fs";
import { crossings } from "./count.mjs";

const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url)));
const [file, rate] = process.argv.slice(2);
const record = JSON.parse(readFileSync(file));
const found = crossings(record, read("lines.json")[record.clip], Number(rate) || record.fps);
for (const [name, want] of Object.entries(read("truth.json")[record.clip])) {
  console.log(`${name}, reference: ${want.events.map(([t, g]) => `${t} ${g}`).join(", ")}`);
  for (const e of found[name])
    console.log(`  ${e.t.toFixed(2)} s  ${e.direction.padEnd(8)} ${e.label.padEnd(13)} track ${e.id}`);
}
