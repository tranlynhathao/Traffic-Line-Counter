import { GROUPS } from "./lib/boxes.js";
import { LineCounter } from "./lib/counter.js";
import { inside, Log } from "./lib/lanes.js";
import { measured } from "./lib/measured.js";
import { Pace } from "./lib/pace.js";
import { compare } from "./lib/score.js";
import { KINDS, say, WAYS } from "./lib/strings.js";
import { Strip } from "./lib/strip.js";
import { Tracker } from "./lib/tracker.js";

const $ = (id) => document.getElementById(id);
const SVG = "http://www.w3.org/2000/svg";
const MAX_LINES = 2;
const NOTED = 0.9; // seconds a fresh count stays highlighted
const SCALE = 18; // CSS pixels of the time scale under a strip

const video = $("video");
const overlay = $("overlay");
const pen = overlay.getContext("2d");
const site = await (await fetch("data/site.json")).json();

let source = null; // the sample clip, or { name, own: true }
let lines = []; // { name, a, b, counter, strip, marks, film }
const tracker = new Tracker();
let tracks = [];
let seen = 0; // media time of the last examined frame
let epoch = 0; // results from before a seek or a new video are dropped
let busy = false;
let ready = false;
const pace = new Pace();
let device = "";
let anything = false; // whether the detector found any vehicle in this video
let moved = false; // looking elsewhere while paused: the count stands until the video runs again
let wanted = !matchMedia("(prefers-reduced-motion: reduce)").matches; // start by itself, once

const number = (v, digits = 0) => v.toLocaleString("en-GB", { maximumFractionDigits: digits });

function icon(name) {
  const svg = document.createElementNS(SVG, "svg");
  const use = document.createElementNS(SVG, "use");
  use.setAttribute("href", `icons.svg#${name}`);
  svg.setAttribute("aria-hidden", "true");
  svg.append(use);
  return svg;
}

const ICONS = {
  "two-wheeler": "motorbike",
  bicycle: "bike",
  car: "car",
  bus: "bus",
  truck: "truck",
  "three-wheeler": "three-wheeler",
};

function make(tag, className, ...children) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  el.append(...children);
  return el;
}

const log = new Log($("list"), {
  kind: (v) => KINDS[v.label],
  way: (v) => `Line ${v.line.name}, ${way(v.line, v.direction)}`,
  pick(v) {
    if (source.live) return;
    video.pause();
    video.currentTime = v.at;
  },
});

// ---------- detector ----------

let worker = null;

function start(model) {
  worker?.terminate();
  ready = busy = false;
  pace.reset();
  worker = new Worker("lib/worker.js", { type: "module" });
  worker.onmessage = ({ data }) => {
    if (data.type === "progress") {
      const mb = (bytes) => number(bytes / 1e6, 1);
      tell("loading", { done: mb(data.loaded), all: mb(data.total || model.bytes) });
    } else if (data.type === "compiling") tell("compiling");
    else if (data.type === "ready") {
      ready = true;
      device = data.provider === "webgpu" ? "WebGPU" : "WASM";
      tell(null);
      look();
      run();
      begin();
    } else if (data.type === "boxes") examined(data);
    else if (data.type === "error") {
      busy = false;
      if (!ready) return tell("failed", { why: data.message });
      console.error(data.message);
      run();
    }
  };
  worker.postMessage({
    type: "load",
    url: new URL(model.src, location.href).href,
    device: new URLSearchParams(location.search).get("device"),
  });
}

/** The first clip plays without being asked, as soon as the detector and the video are there. */
function begin() {
  if (!wanted || !ready || video.readyState < 2 || document.hidden) return;
  wanted = false;
  if (video.paused) video.play();
}

function tell(key, values) {
  $("notice").textContent = key ? say(key, values) : "";
  $("notice").hidden = !key;
}

/** Send the current frame, unless the detector is still busy with the one before. */
async function look() {
  if (!ready || busy || !video.videoWidth || video.readyState < 2) return;
  const t = clock();
  if (t === pace.asked) return; // already examined; the next frame asks again
  busy = true;
  pace.ask(t, performance.now());
  const [width, height] = [video.videoWidth, video.videoHeight];
  try {
    const options = { resizeWidth: 640, resizeHeight: 640, resizeQuality: "medium" };
    const bitmap = await createImageBitmap(video, options);
    worker.postMessage({ type: "frame", bitmap, t, width, height, epoch }, [bitmap]);
  } catch {
    busy = false; // the video changed under our hands
    run();
  }
}

function examined({ dets, t, epoch: then }) {
  busy = false;
  if (then !== epoch) {
    look();
    return run();
  }
  tracks = tracker.update(dets, t);
  if (tracks.length) anything = true;
  seen = t;
  for (const line of lines) {
    Strip.follow(line.passes, tracks, line, t, video.videoHeight);
    if (moved) continue;
    // The mark keeps the passage it was counted in; a later one gets its own.
    for (const event of line.counter.update(tracks, t)) {
      const box = ahead(tracks.find((track) => track.id === event.id));
      const mark = { ...event, pass: line.passes.get(event.id), line, box, at: video.currentTime };
      mark.n = line.marks.push(mark);
      log.add(mark, video, box);
    }
  }
  pace.done(t, performance.now());
  refresh();
  if (video.paused) paint();
  else look();
  run();
  if (video.ended) finish();
}

/** Where a vehicle is by now, some time after the frame it was found in. */
function ahead(track) {
  const lag = Math.max(0, Math.min(0.25, clock() - seen));
  return track.box.map((v, i) => v + (i < 2 ? (track.vel[i] ?? 0) * lag : 0));
}

/** Slow the video down rather than let fast motorbikes slip between two examined frames. */
function run() {
  if (source?.live) return;
  const rate = pace.rate;
  if (!video.playbackRate || Math.abs(rate - video.playbackRate) > 0.08) video.playbackRate = rate;
}

/** Let the video stand still: the detector is not ready, or still busy with an earlier moment. */
function wait() {
  if (!source?.live) video.playbackRate = 0;
}

const stamp = (t) => `${Math.floor(t / 60)}:${(Math.floor((t % 60) * 10) / 10).toFixed(1).padStart(4, "0")}`;
const clock = () => (source?.live ? performance.now() / 1000 - source.began : video.currentTime);

// ---------- lines ----------

function setLines(list) {
  lines = [];
  $("films").replaceChildren();
  $("handles").replaceChildren();
  list.forEach((l) => addLine(l));
  resize();
  refresh();
}

function addLine({ a, b, truth = null }) {
  const name = lines.length ? "B" : "A";
  const canvas = make("canvas");
  const tag = make("div", "tag", make("b", "", name));
  const film = make("div", "film", tag, make("div", "roll", canvas));
  const line = { name, a: [...a], b: [...b], truth, marks: [], passes: new Map(), film, canvas };
  line.counter = new LineCounter(line.a, line.b);
  line.strip = new Strip(canvas, line);
  canvas.tabIndex = 0;
  canvas.setAttribute("role", "slider");
  for (const [name, value] of [["valuemin", 0], ["valuemax", 0], ["valuenow", 0]])
    canvas.setAttribute(`aria-${name}`, value);
  canvas.addEventListener("click", (e) => jump(line, e.offsetX / canvas.clientWidth));
  canvas.addEventListener("keydown", (e) => {
    const move = { ArrowLeft: -0.5, ArrowRight: 0.5 }[e.key];
    if (move && !source.live) {
      e.preventDefault();
      video.currentTime = Math.max(0, video.currentTime + move);
    }
  });
  if (lines.length) {
    const remove = make("button", "remove", icon("trash"));
    remove.type = "button";
    remove.title = say("remove", { name });
    remove.setAttribute("aria-label", remove.title);
    remove.addEventListener("click", () => {
      lines = lines.filter((l) => l !== line);
      log.keep((v) => v.line !== line);
      film.remove();
      line.grips.forEach((g) => g.remove());
      $("add").disabled = false;
      refresh();
      resize();
    });
    tag.append(remove);
  }
  line.grips = [line.a, line.b].map((end) => grip(line, end));
  line.grips.forEach((g) => g.setAttribute("aria-label", say("handle", { name })));
  canvas.setAttribute("aria-label", say("film", { name }));
  $("handles").append(...line.grips);
  $("films").append(film);
  lines.push(line);
  $("add").disabled = lines.length >= MAX_LINES;
}

/** A draggable end of a line; also moves with the arrow keys. */
function grip(line, end) {
  const button = make("button", "grip");
  button.type = "button";
  const move = (x, y) => {
    end[0] = Math.min(video.videoWidth, Math.max(0, x));
    end[1] = Math.min(video.videoHeight, Math.max(0, y));
    line.truth = null; // the reference count belongs to the original line
    clear(line);
    place();
    paint();
  };
  button.addEventListener("pointerdown", (e) => {
    button.setPointerCapture(e.pointerId);
    e.preventDefault();
    button.focus();
  });
  button.addEventListener("pointermove", (e) => {
    if (!button.hasPointerCapture(e.pointerId)) return;
    const box = overlay.getBoundingClientRect();
    move(
      ((e.clientX - box.left) / box.width) * video.videoWidth,
      ((e.clientY - box.top) / box.height) * video.videoHeight,
    );
  });
  button.addEventListener("keydown", (e) => {
    const step = e.shiftKey ? 20 : 4;
    const by = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    if (!by[e.key]) return;
    e.preventDefault();
    move(end[0] + by[e.key][0], end[1] + by[e.key][1]);
  });
  return button;
}

function place() {
  for (const line of lines)
    line.grips.forEach((g, i) => {
      const [x, y] = i ? line.b : line.a;
      g.style.left = `${(x / video.videoWidth) * 100}%`;
      g.style.top = `${(y / video.videoHeight) * 100}%`;
    });
}

function clear(line) {
  line.counter.reset();
  line.marks = [];
  line.passes.clear();
  line.result = null;
  log.keep((v) => v.line !== line);
  $("check").textContent = "";
  line.strip.reset(source?.live ? Infinity : video.duration);
  refresh();
}

function restart() {
  epoch += 1;
  tracker.reset();
  tracks = [];
  seen = 0;
  moved = anything = false;
  pace.restart();
  lines.forEach(clear);
  $("check").textContent = "";
}

function jump(line, share) {
  if (source.live) return;
  const t = line.strip.start + share * line.strip.span;
  if (t > video.duration) return;
  video.pause();
  video.currentTime = t;
}

// ---------- drawing ----------

/** The whole video in the middle of its place. */
function fit() {
  const [w, h] = [video.videoWidth, video.videoHeight];
  if (!w) return;
  $("stage").style.setProperty("--shape", `${w} / ${h}`);
  const [, , width, height] = inside(w, h, $("stage").clientWidth, $("stage").clientHeight);
  Object.assign($("frame").style, { width: `${width}px`, height: `${height}px` });
}

function resize() {
  if (!$("stage").clientWidth) return; // the other view is open
  const dpr = Math.min(devicePixelRatio || 1, 2);
  fit();
  overlay.width = Math.round(overlay.clientWidth * dpr);
  overlay.height = Math.round(overlay.clientHeight * dpr);
  const seconds = source?.live ? 0 : Math.min(video.duration || 0, 40);
  for (const { canvas, strip, counter } of lines) {
    canvas.style.minWidth = `${Math.round(seconds * canvas.clientHeight * 0.25)}px`; // vehicles keep their proportions
    const [w, h] = [Math.round(canvas.clientWidth * dpr), Math.round(canvas.clientHeight * dpr)];
    if (!w || (canvas.width === w && canvas.height === h)) continue;
    canvas.width = w;
    canvas.height = h;
    strip.foot = Math.round(SCALE * dpr);
    if (!counter.events.length) strip.reset(source?.live ? Infinity : video.duration);
  }
  place();
  paint();
}

function paint() {
  const scale = overlay.width / (video.videoWidth || 1);
  const px = overlay.width / (overlay.clientWidth || 1); // device pixels per CSS pixel
  const t = clock();
  $("clock").textContent = source?.live ? stamp(t) : `${stamp(t)} / ${stamp(video.duration || 0)}`;
  pen.setTransform(1, 0, 0, 1, 0, 0);
  pen.clearRect(0, 0, overlay.width, overlay.height);

  function frame(box, count, color) {
    const [cx, cy, w, h] = box.map((v) => v * scale);
    pen.lineWidth = (count ? 3 : 1.25) * px;
    pen.strokeStyle = color;
    pen.strokeRect(cx - w / 2, cy - h / 2, w, h);
    if (count) plate(pen, String(count), cx, cy - h / 2 - 4 * px, 16 * px);
  }
  const fresh = new Map();
  for (const line of lines)
    line.marks.forEach((m, n) => !moved && t - m.t < NOTED && t >= m.t - 0.2 && fresh.set(m.id, n + 1));
  for (const track of tracks) {
    if (moved) break;
    const count = fresh.get(track.id);
    frame(ahead(track), count, count ? "#ffd21f" : "rgba(255,255,255,0.72)");
  }
  if (moved)
    for (const line of lines)
      line.marks.forEach((m, n) => Math.abs(m.at - t) < 0.05 && frame(m.box, n + 1, "#ffd21f"));

  for (const line of lines) {
    const [a, b] = [line.a, line.b].map(([x, y]) => [x * scale, y * scale]);
    pen.lineCap = "butt";
    for (const [color, width] of [
      ["rgba(20,22,25,0.5)", 7],
      ["#ffffff", 4],
    ]) {
      pen.strokeStyle = color;
      pen.lineWidth = width * px;
      pen.beginPath();
      pen.moveTo(...a);
      pen.lineTo(...b);
      pen.stroke();
    }
    {
      const edge = 14 * px;
      const x = Math.min(overlay.width - edge, Math.max(edge, b[0]));
      plate(pen, line.name, x, Math.max(24 * px, b[1] - 14 * px), 15 * px, "#0b4da2", "#ffffff");
    }
    paintFilm(line, t, px);
  }
}

/** A small plate with a rim, like the numbers and letters along a road. */
function plate(c, text, x, y, size, color = "#ffd21f", ink = "#1c1f22") {
  c.font = `800 ${size}px Overpass`;
  const w = c.measureText(text).width + size * 0.7;
  const h = size * 1.3;
  c.beginPath();
  c.roundRect(x - w / 2, y - h, w, h, size * 0.2);
  c.fillStyle = color;
  c.fill();
  c.lineWidth = size * 0.09;
  c.strokeStyle = ink;
  c.stroke();
  c.fillStyle = ink;
  c.textAlign = "center";
  c.textBaseline = "middle";
  c.fillText(text, x, y - h / 2 + size * 0.08);
}

function paintFilm(line, t, px) {
  const { strip, canvas } = line;
  strip.draw();
  const c = strip.ctx;
  const { width } = canvas;
  const height = canvas.height - strip.foot;
  scale(c, strip, height, width, px);
  const placed = [];
  /** A plate near its place, moved up or down where another one already is. */
  const label = (text, x, y, color) => {
    const [w, h] = [(text.length * 7 + 12) * px, 17 * px];
    const free = (at) => at >= h && at <= height && placed.every((p) => Math.abs(p.x - x) > (p.w + w) / 2 || Math.abs(p.y - at) >= h);
    const spot = [0, 1, -1, 2, -2, 3, -3, 4, 5, 6].map((n) => y + n * h).find(free) ?? y;
    placed.push({ text, x, y: spot, w, color });
  };
  const wrong = new Set(line.result?.extra.map((e) => `${e.id} ${e.t}`));
  line.marks.forEach((m, n) => {
    const extra = wrong.has(`${m.id} ${m.t}`);
    const color = extra ? "#ff8f7a" : "#ffd21f";
    const pass = m.pass ?? { t0: m.t, t1: m.t, low: 0, high: 1 };
    const [x0, x1] = [strip.seen(pass.t0), strip.seen(pass.t1)];
    if (x1 < 0) return;
    const [top, bottom] = [(1 - pass.high) * height, (1 - pass.low) * height];
    c.lineWidth = 2 * px;
    c.strokeStyle = color;
    if (extra) c.setLineDash([5 * px, 4 * px]);
    c.strokeRect(x0, top, Math.max(6 * px, x1 - x0), bottom - top);
    c.setLineDash([]);
    const text = extra ? `${n + 1} extra` : String(n + 1);
    label(text, (x0 + x1) / 2, Math.max(17 * px, top - 2 * px), color);
  });
  if (line.result)
    for (const [when] of line.result.missed) {
      c.setLineDash([5 * px, 4 * px]);
      c.lineWidth = 2 * px;
      c.strokeStyle = "#ff8f7a";
      const x = strip.seen(when - 0.2);
      c.strokeRect(x, 2 * px, strip.seen(when + 0.2) - x, height - 4 * px);
      c.setLineDash([]);
      label("missed", strip.seen(when), height - 6 * px, "#ff8f7a");
    }
  for (const { text, x, y, color } of placed) plate(c, text, x, y, 12 * px, color);
  const x = Math.min(width - px, strip.seen(t));
  c.fillStyle = "#ffd21f";
  c.fillRect(x, 0, 2 * px, canvas.height);
  canvas.setAttribute("aria-valuenow", t.toFixed(1));
  canvas.setAttribute("aria-valuemax", (strip.start + strip.span).toFixed(1));
  canvas.setAttribute("aria-valuetext", say("at", { t: number(t, 1), n: line.marks.length }));
  // On narrow screens the strip is wider than the page and follows the moment being shown.
  const roll = canvas.parentElement;
  if (!video.paused && roll.scrollWidth > roll.clientWidth)
    roll.scrollLeft = x / px - roll.clientWidth * 0.8;
}

/** Seconds under a strip. */
function scale(c, strip, top, width, px) {
  c.fillStyle = "#c9cdd2";
  c.font = `500 ${12 * px}px Overpass`;
  c.textBaseline = "middle";
  const second = strip.seen(1) - strip.seen(0);
  const step = [1, 2, 5, 10, 20].find((n) => n * second > 44 * px) ?? 40;
  for (let t = Math.ceil(strip.start / step) * step; t <= strip.start + strip.span; t += step) {
    const x = strip.seen(t);
    if (x > width - 20 * px) break;
    c.fillRect(x, top, px, 5 * px);
    c.textAlign = "left";
    c.fillText(`${t} s`, x + 4 * px, top + (SCALE / 2 + 1) * px);
  }
}

// ---------- the tally ----------

/** On-screen angle of the way a vehicle goes when it counts as "forward". */
function heading({ a, b }) {
  return (Math.atan2(b[0] - a[0], -(b[1] - a[1])) * 180) / Math.PI;
}

/** Which way that is, in words. */
function way(line, direction) {
  const angle = heading(line) + (direction === "forward" ? 0 : 180);
  return WAYS[((Math.round(angle / 90) % 4) + 4) % 4];
}

const ALWAYS = ["two-wheeler", "car", "bus", "truck"];
let laid = ""; // the lines and kinds the table is laid out for
let cells = []; // { el, count }
let only = null; // the cell whose vehicles are listed alone

/** The counts of every line, by direction and kind; a number lists its vehicles. */
function lay(kinds) {
  const test = (line, direction, group) => (v) =>
    (!line || (v.line === line && v.direction === direction)) && (!group || v.label === group);
  cells = [];
  const row = (head, line, direction) =>
    make(
      "tr",
      line ? "" : "sum",
      head,
      ...[...kinds, null].map((group) => {
        const el = make("td");
        const words = `${group ? KINDS[group] : "All vehicles"}${line ? `, line ${line.name}, ${way(line, direction)}` : ""}`;
        cells.push({ el, words, test: test(line, direction, group), was: null });
        return el;
      }),
    );
  const head = kinds.map((g) => {
    const th = make("th", "", icon(ICONS[g]), make("span", "unseen", KINDS[g]));
    th.title = KINDS[g];
    return th;
  });
  const rows = lines.flatMap((line) =>
    ["backward", "forward"].map((direction) => {
      const arrow = icon("arrow-right");
      arrow.style.transform = `rotate(${heading(line) + (direction === "forward" ? 0 : 180)}deg)`;
      const th = make("th", "", make("b", "", line.name), arrow, make("span", "unseen", ` ${way(line, direction)}`));
      th.title = `Line ${line.name}, ${way(line, direction)}`;
      return row(th, line, direction);
    }),
  );
  $("tally").replaceChildren(
    make("thead", "", make("tr", "", make("th", "", "Line"), ...head, make("th", "", "All"))),
    make("tbody", "", ...rows, row(make("th", "", "All"))),
  );
  $("tally").querySelectorAll("thead th").forEach((th) => (th.scope = "col"));
  $("tally").querySelectorAll("tbody th").forEach((th) => (th.scope = "row"));
}

function refresh() {
  const marks = lines.flatMap((l) => l.marks);
  const kinds = GROUPS.filter((g) => ALWAYS.includes(g) || marks.some((m) => m.label === g));
  const layout = JSON.stringify([kinds, lines.map((l) => [l.name, Math.round(heading(l))])]);
  if (layout !== laid) {
    lay(kinds);
    choose(null);
  }
  laid = layout;
  for (const cell of cells) {
    const n = marks.filter(cell.test).length;
    if (n === cell.was) continue;
    if (cell.was !== null && n > cell.was) {
      cell.el.classList.add("new");
      clearTimeout(cell.timer);
      cell.timer = setTimeout(() => cell.el.classList.remove("new"), NOTED * 1000);
    }
    cell.was = n;
    if (!n) {
      cell.el.replaceChildren(make("span", "none", "0"));
      if (only === cell) choose(null);
      continue;
    }
    const button = cell.el.querySelector("button") ?? make("button", "", make("b"), make("span", "unseen", ` ${cell.words}`));
    button.type = "button";
    button.querySelector("b").textContent = number(n);
    button.onclick = () => choose(only === cell ? null : cell);
    button.setAttribute("aria-pressed", String(only === cell));
    if (!button.isConnected) cell.el.replaceChildren(button);
  }
  $("save").disabled = !marks.length;
  $("empty").textContent = marks.length ? "" : say("waiting");
  if (pace.cycles.length > 2) {
    const text = [say("speed", { device, ms: number(pace.cycle) })];
    if (!source.live && pace.rate < 0.95) text.push(say("slowed", { rate: number(pace.rate, 2) }));
    if (pace.unseen >= 0.5) text.push(say("unseen", { s: number(pace.unseen, 1) }));
    $("status").textContent = text.join(", ");
  }
}

/** List the vehicles behind one number, or all of them. */
function choose(cell) {
  only = cell;
  for (const { el } of cells) el.querySelector("button")?.setAttribute("aria-pressed", String(el === cell?.el));
  log.filter(cell && cell.test);
  $("log-title").textContent = cell ? cell.words : "Vehicles";
  $("all").hidden = !cell;
}

/** At the end of a video: say so when there was nothing to count, and hold a sample against its reference count. */
function finish() {
  if (!lines.some((l) => l.marks.length)) $("empty").textContent = say(anything ? "none" : "nothing");
  const checked = lines.filter((l) => l.truth && !l.result);
  for (const line of checked) line.result = compare(line.counter.events, line.truth);
  const results = lines.map((l) => l.result).filter(Boolean);
  if (!results.length) return;
  for (const line of checked) {
    const wrong = new Set(line.result.extra.map((e) => `${e.id} ${e.t}`));
    log.mark((v) => v.line === line && wrong.has(`${v.id} ${v.t}`), "extra");
    for (const [t, label, direction] of line.result.missed) log.add({ t, at: t, label, direction, line });
  }
  const sum = (pickValue) => results.reduce((n, r) => n + pickValue(r), 0);
  const { from, until } = lines.find((l) => l.result).truth;
  const part = from > 0 || until < video.duration - 0.5;
  $("check").textContent = say(part ? "checkedPart" : "checked", {
    from: number(from, 1),
    until: number(until, 1),
    truth: sum((r) => r.truth),
    hit: sum((r) => r.hit),
    missed: sum((r) => r.missed.length),
    extra: sum((r) => r.extra.length),
  });
  paint();
}

function table() {
  const rows = [["line", "number", "seconds", "vehicle", "direction"]];
  for (const line of lines)
    for (const m of line.marks) rows.push([line.name, m.n, m.t.toFixed(2), KINDS[m.label].toLowerCase(), way(line, m.direction)]);
  const blob = new Blob([rows.map((r) => r.join(",")).join("\n") + "\n"], { type: "text/csv" });
  const link = make("a");
  link.href = URL.createObjectURL(blob);
  link.download = `counts-${source.id}.csv`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

// ---------- video ----------

const DEFAULT_LINE = (w, h) => [{ a: [w * 0.5, h * 0.92], b: [w * 0.5, h * 0.45] }];

async function open(next) {
  epoch += 1;
  source?.stream?.getTracks().forEach((track) => track.stop());
  if (source?.url) URL.revokeObjectURL(source.url);
  source = next;
  video.srcObject = next.stream ?? null;
  if (!next.stream) video.src = next.src;
  document.querySelectorAll("#clips button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.id === next.id)));
  $("again").disabled = Boolean(next.live);
  $("status").textContent = "";
}

video.addEventListener("loadeddata", () => {
  restart();
  setLines(source.lines ?? DEFAULT_LINE(video.videoWidth, video.videoHeight));
  lines.forEach((l) => l.strip.reset(source.live ? Infinity : video.duration));
  if (source.live) video.play();
  look();
  begin();
});
video.addEventListener("error", () => source && !source.stream && tell("noVideo"));
/** Go on counting from here: what came later has not happened yet. */
function rewind() {
  moved = false;
  log.keep((v) => v.t <= video.currentTime && v.n);
  for (const line of lines) {
    line.counter.rewind(video.currentTime);
    line.marks = line.marks.filter((m) => m.t <= video.currentTime);
    line.result = null;
  }
  $("check").textContent = "";
  refresh();
}

video.addEventListener("seeking", () => {
  epoch += 1;
  pace.jump();
  tracker.reset();
  tracks = [];
  if (video.paused && lines.some((l) => l.marks.length)) moved = true;
  else rewind();
});
video.addEventListener("seeked", () => {
  look();
  paint();
});
for (const name of ["play", "pause", "ended"]) video.addEventListener(name, buttons);
video.addEventListener("play", () => {
  if (moved) rewind();
  if (!ready) wait();
  tick();
});
video.addEventListener("ended", () => {
  look();
  if (!busy) finish();
});
// A page in the background gets no frames, so the count would go on with holes in it.
document.addEventListener("visibilitychange", () => {
  if (document.hidden && !source?.live) video.pause();
});

function buttons() {
  const running = !video.paused && !video.ended;
  $("play").querySelector("use").setAttribute("href", `icons.svg#player-${running ? "pause" : "play"}`);
  $("play").querySelector("span").textContent = running ? "Pause" : "Count";
}

function tick() {
  const next = video.requestVideoFrameCallback?.bind(video) ?? requestAnimationFrame;
  next(() => {
    const t = clock();
    if (!video.seeking) for (const line of lines) line.strip.push(video, t);
    look();
    if (!ready || (busy && pace.ahead(t))) wait();
    paint();
    if (!video.paused && !video.ended) tick();
  });
}

// ---------- controls ----------

$("play").addEventListener("click", () => {
  if (video.ended) restart();
  if (video.paused || video.ended) video.play();
  else video.pause();
});
$("again").addEventListener("click", () => {
  video.currentTime = 0;
  restart();
  video.play();
});
$("add").addEventListener("click", () => {
  const [w, h] = [video.videoWidth, video.videoHeight];
  addLine({ a: [w * 0.25, h * 0.8], b: [w * 0.75, h * 0.8] });
  resize();
  clear(lines.at(-1));
  lines.at(-1).grips[0].focus();
});
$("save").addEventListener("click", table);
$("file").addEventListener("change", ({ target }) => {
  const [file] = target.files;
  if (!file) return;
  const url = URL.createObjectURL(file);
  wanted = false; // first the lines go where they belong
  open({ id: "own", src: url, url });
  target.value = "";
});
$("camera").addEventListener("click", async () => {
  try {
    const video = { facingMode: "environment", width: { ideal: 1280 } };
    const stream = await navigator.mediaDevices.getUserMedia({ video, audio: false });
    open({ id: "camera", stream, live: true, began: performance.now() / 1000 });
  } catch {
    tell("noCamera");
  }
});

$("all").addEventListener("click", () => choose(null));

$("clips").replaceChildren(
  ...site.clips.map((clip) => {
    const image = make("img");
    Object.assign(image, { src: clip.poster, alt: "", width: 320, height: 180 });
    const button = make("button", "", image, make("span", "", clip.name.en));
    button.type = "button";
    button.dataset.id = clip.id;
    button.addEventListener("click", () => {
      wanted = true;
      open(clip);
    });
    return button;
  }),
);
$("accuracy").replaceChildren(...measured({ site, make, icon, ICONS }));

// ---------- views ----------

const tabs = [...document.querySelectorAll("[role=tab]")];
function show(id) {
  if (!tabs.some((t) => t.hash === `#${id}`)) id = "count";
  for (const t of tabs) {
    const on = t.hash === `#${id}`;
    t.setAttribute("aria-selected", String(on));
    t.tabIndex = on ? 0 : -1;
    $(t.hash.slice(1)).hidden = !on;
  }
  if (id !== "count" && !source?.live) video.pause();
}
for (const t of tabs)
  t.addEventListener("click", (e) => {
    e.preventDefault();
    history.replaceState(null, "", t.hash);
    show(t.hash.slice(1));
  });
document.querySelector(".tabs").addEventListener("keydown", (e) => {
  const by = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
  if (!by) return;
  e.preventDefault();
  const next = tabs[(tabs.indexOf(document.activeElement) + by + tabs.length) % tabs.length];
  next.focus();
  next.click();
});
addEventListener("hashchange", () => show(location.hash.slice(1)));

new ResizeObserver(resize).observe($("stage"));
document.fonts?.ready.then(paint);

buttons();
show(location.hash.slice(1));
open(site.clips[0]);
start(site.models[0]);
document.documentElement.dataset.ready = "true";
