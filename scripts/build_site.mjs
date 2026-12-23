// Collects what the page shows from the files that hold it: lines, reference counts and results.
//
//   node scripts/build_site.mjs [results folder, default eval/results]

import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const path = (p) => new URL(`../${p}`, import.meta.url);
const read = (p) => JSON.parse(readFileSync(path(p)));

const CLIPS = [
  ["39119259", "Vòng xoay, ban ngày", "Roundabout, day"],
  ["36135626", "Ngã tư, buổi tối", "Junction, night"],
  ["13275194", "Rẽ trái giờ đông xe", "Left turn, rush hour"],
  ["31934337", "Đại lộ, ban đêm", "Avenue, night"],
  ["13275193", "Qua ngã tư đông xe", "Busy crossing"],
];
const MODELS = read("web/models/models.json");
const RESULTS = process.argv[2] ?? fileURLToPath(path("eval/results"));
const result = (name) => {
  const file = join(RESULTS, `${name}.json`);
  return existsSync(file) ? JSON.parse(readFileSync(file)) : null;
};

const lines = read("eval/lines.json");
const truth = read("eval/truth.json");
const site = {
  clips: CLIPS.filter(([id]) => existsSync(path(`web/clips/${id}.mp4`))).map(([id, vi, en]) => ({
    id,
    name: { vi, en },
    src: `clips/${id}.mp4`,
    poster: `clips/${id}.jpg`,
    lines: Object.entries(lines[id]).map(([name, l]) => ({ ...l, truth: truth[id][name] })),
  })),
  models: MODELS.map((m) => {
    const file = readFileSync(path(`web/${m.src}`));
    const mark = createHash("sha256").update(file).digest("hex").slice(0, 10);
    return { ...m, src: `${m.src}?v=${mark}`, bytes: file.length }; // a new model gets a new address
  }),
  counting: [result("counting-tuning"), result("counting-final")].filter(Boolean),
  detectors: result("detectors"),
};
writeFileSync(path("web/data/site.json"), JSON.stringify(site) + "\n");
console.log(`${site.clips.length} clips, ${site.models.length} models`);
