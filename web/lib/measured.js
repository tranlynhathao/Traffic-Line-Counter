// The part of the page below the kerb: how the counts and the detectors were measured.

const COLUMNS = ["two-wheeler", "bicycle", "car", "bus", "truck", "three-wheeler"];
const SOURCES = [
  ["UVH-26, CC BY 4.0", "https://huggingface.co/datasets/iisc-aim/UVH-26"],
  ["D-FINE, Apache 2.0", "https://github.com/Peterande/D-FINE"],
  ["ONNX Runtime Web, MIT", "https://onnxruntime.ai/"],
  ["Tabler Icons, MIT", "https://tabler.io/icons"],
];

export function measured({ site, lang, say, number, make, icon, ICONS }) {
  const named = Object.fromEntries((site.detectors?.models ?? []).map((m) => [m.id, m]));
  const block = (title, ...children) => make("section", "block", make("h2", "", say(title)), ...children);
  const out = [];

  const rows = site.counting.flatMap(({ set, rows }) => rows.map((r) => ({ ...r, set })));
  const clips = [...new Set(rows.map((r) => r.clip))];
  if (rows.length) {
    const groups = clips.map((clip) => {
      const mine = rows.filter((r) => r.clip === clip);
      const title = site.clips.find((c) => c.id === clip)?.name[lang] ?? clip;
      const lines = Object.keys(named)
        .filter((id) => mine.some((r) => r.model === id))
        .map((id) => {
          const own = mine.filter((r) => r.model === id);
          const vehicles = own.flatMap((r) => r.vehicles);
          const values = {
            hit: vehicles.filter(([, hit]) => hit).length,
            truth: vehicles.length,
            n: own.reduce((sum, r) => sum + r.extra, 0),
          };
          const row = make("div", "vehicles");
          row.setAttribute("role", "img");
          row.setAttribute("aria-label", say("found", values));
          for (const [group, hit] of vehicles) {
            const symbol = icon(ICONS[group]);
            if (!hit) symbol.classList.add("missed");
            row.append(symbol);
          }
          const score = make("p", "score", make("b", "", say("score", values)));
          if (values.n) score.append(" ", make("span", "extra", say("extra", values)));
          return make("div", "race", make("p", "who", named[id].name), score, row);
        });
      const head = make("h3", "", title, " ", make("small", "", say(mine[0].set)));
      return make("div", "clip", head, ...lines);
    });
    out.push(block("countTitle", make("p", "lead", say("countLead")), ...groups));
  }

  if (site.detectors) {
    const { models, images } = site.detectors;
    const best = Object.fromEntries(COLUMNS.map((g) => [g, Math.max(...models.map((m) => m.ap[g]))]));
    const th = (text, scope) => Object.assign(make("th", "", text), { scope });
    const head = make("tr", "", th("Model", "col"), ...COLUMNS.map((g) => th(say(g), "col")), th(say("size"), "col"), th(say("time"), "col"));
    const body = models.map((m) => {
      const name = th(m.name, "row");
      if (m.shipped) name.append(" ", make("small", "", say("inPage")));
      const cells = COLUMNS.map((g) =>
        make("td", m.ap[g] === best[g] ? "best" : "", m.ap[g].toFixed(2).replace(".", lang === "vi" ? "," : ".")),
      );
      return make("tr", "", name, ...cells, make("td", "", `${number(m.mb)} MB`), make("td", "", m.ms ? `${number(m.ms)} ms` : ""));
    });
    const table = make("table", "", make("thead", "", head), make("tbody", "", ...body));
    const scroller = make("div", "wide", table);
    scroller.tabIndex = 0;
    scroller.setAttribute("role", "region");
    scroller.setAttribute("aria-label", say("detectTitle"));
    out.push(block("detectTitle", make("p", "lead", say("detectLead", { images: number(images) })), scroller));
  }

  const first = rows.filter((r) => r.model === rows[0]?.model);
  const values = {
    vehicles: number(first.reduce((n, r) => n + r.vehicles.length, 0)),
    clips: number(new Set(first.map((r) => r.clip)).size),
  };
  const limits = make("ul", "", ...say("limits", values).map((text) => make("li", "", text)));
  out.push(block("limitsTitle", limits));

  const link = ([name, href]) => Object.assign(make("a", "", name), { href });
  const films = site.clips.map((c) => [`Pexels ${c.id}`, `https://www.pexels.com/video/${c.id}/`]);
  out.push(block("sourcesTitle", make("p", "sources-list", ...[...films, ...SOURCES].map(link))));
  return out;
}
