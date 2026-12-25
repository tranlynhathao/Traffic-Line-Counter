// The second view: how the counts and the detectors were measured, and when not to trust them.

import { KINDS } from "./strings.js";

const SOURCES = [
  ["UVH-26, CC BY 4.0", "https://huggingface.co/datasets/iisc-aim/UVH-26"],
  ["D-FINE, Apache 2.0", "https://github.com/Peterande/D-FINE"],
  ["ONNX Runtime Web, MIT", "https://onnxruntime.ai/"],
  ["Tabler Icons, MIT", "https://tabler.io/icons"],
];
const SETS = [
  ["final", "Clips scored once, after all settings were fixed"],
  ["tuning", "Clips used while choosing the settings"],
];

/** What a detector did on some clips: vehicles in the reference count, matched, and counted without a match. */
function sum(rows) {
  const vehicles = rows.flatMap((r) => r.vehicles);
  return { truth: vehicles.length, hit: vehicles.filter(([, hit]) => hit).length, extra: rows.reduce((n, r) => n + r.extra, 0), vehicles };
}

export function measured({ site, make, icon, ICONS }) {
  const { models, images } = site.detectors;
  const rows = site.counting.flatMap(({ set, rows }) => rows.map((r) => ({ ...r, set })));
  const th = (text, scope, className) => Object.assign(make("th", className, text), { scope });
  const title = (m, scope) => {
    const cell = th(m.name, scope);
    if (m.shipped) cell.append(make("small", "", "on this page"));
    return cell;
  };
  const score = (own, all) => {
    const { truth, hit, extra } = sum(own);
    const text = make("span", "", ` ${truth - hit} missed, ${extra} extra`);
    return make("td", all, make("b", "", `${hit} of ${truth}`), text);
  };

  const count = make("table", "counting", make("thead", "", make("tr", "", th("Clip", "col"), ...models.map((m) => title(m, "col")), th("Vehicle by vehicle, this page", "col"))));
  for (const [set, name] of SETS) {
    const mine = rows.filter((r) => r.set === set);
    const clips = [...new Set(mine.map((r) => r.clip))];
    const of = (m, list) => list.filter((r) => r.model === m.id);
    const each = make("tbody", "", make("tr", "set", th(name, "row"), ...models.map((m) => score(of(m, mine), "")), make("td")));
    for (const clip of clips) {
      const here = mine.filter((r) => r.clip === clip);
      const symbols = make("td", "vehicles");
      const page = sum(of(models.find((m) => m.shipped), here));
      for (const [group, hit] of page.vehicles) {
        const symbol = icon(ICONS[group]);
        if (!hit) symbol.classList.add("missed");
        symbols.append(symbol);
      }
      symbols.append(make("span", "unseen", `${page.hit} of ${page.truth} matched`));
      each.append(make("tr", "", th(site.clips.find((c) => c.id === clip)?.name.en ?? clip, "row"), ...models.map((m) => score(of(m, here), "")), symbols));
    }
    count.append(each);
  }

  const groups = Object.keys(KINDS);
  const best = Object.fromEntries(groups.map((g) => [g, Math.max(...models.map((m) => m.ap[g]))]));
  const detect = make(
    "table",
    "detecting",
    make("thead", "", make("tr", "", th("Detector", "col"), ...groups.map((g) => th(KINDS[g], "col")), th("Size", "col"), th("Per frame", "col"))),
    make(
      "tbody",
      "",
      ...models.map((m) =>
        make(
          "tr",
          "",
          title(m, "row"),
          ...groups.map((g) => make("td", m.ap[g] === best[g] ? "best" : "", m.ap[g].toFixed(2))),
          make("td", "", `${Math.round(m.mb)} MB`),
          make("td", "", m.ms ? `${Math.round(m.ms)} ms` : ""),
        ),
      ),
    ),
  );
  const wide = (table, label) => {
    const box = make("div", "wide", table);
    box.tabIndex = 0;
    box.setAttribute("role", "region");
    box.setAttribute("aria-label", label);
    return box;
  };

  const all = sum(rows.filter((r) => models.find((m) => m.shipped).id === r.model)).truth;
  const link = ([name, href]) => make("li", "", Object.assign(make("a", "", name), { href }));
  const films = site.clips.map((c) => [`Pexels ${c.id}`, `https://www.pexels.com/video/${c.id}/`]);
  const block = (name, ...children) => make("section", "", make("h2", "", name), ...children);
  return [
    make(
      "div",
      "tables",
      block(
        "Counts against a reference count",
        make("p", "", "Every crossing was noted from the video frames before any model ran. It has not been recounted independently. The tracker and the counter that were scored are the ones this page runs. Outlined vehicles were missed."),
        wide(count, "Counts against a reference count"),
      ),
      block(
        "Detection on traffic camera images",
        make("p", "", `Average precision (AP50:95) on ${images.toLocaleString("en-GB")} images used neither for training nor for choosing a model; 1 is perfect. Time per frame: median in the browser on an Apple M1 with WebGPU, measured before fine-tuning.`),
        wide(detect, "Detection on traffic camera images"),
      ),
    ),
    make(
      "div",
      "notes",
      block(
        "When not to trust a count",
        make(
          "ul",
          "",
          ...[
            "The camera has to stand still. Shaking or panning creates crossings that never happened.",
            "Vehicles side by side can hide each other just as they cross. A line where traffic spreads out, seen from above, misses fewer.",
            "On a slow computer the video is slowed down. If some seconds still go by unexamined, the page says how many.",
            `The check covers ${all} vehicles in ${site.clips.length} clips: enough to show large errors, not enough to speak for every road.`,
          ].map((text) => make("li", "", text)),
        ),
      ),
      block("Sources", make("ul", "", ...[...films, ...SOURCES].map(link))),
    ),
  ];
}
