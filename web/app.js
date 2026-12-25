import { GROUPS } from "./lib/boxes.js";
import { LineCounter } from "./lib/counter.js";
import { Lanes } from "./lib/lanes.js";
import { measured } from "./lib/measured.js";
import { Pace } from "./lib/pace.js";
import { compare } from "./lib/score.js";
import { STRINGS } from "./lib/strings.js";
import { Strip } from "./lib/strip.js";
import { Tracker } from "./lib/tracker.js";

const $ = (id) => document.getElementById(id);
const SVG = "http://www.w3.org/2000/svg";
const MAX_LINES = 2;
const NOTED = 0.9; // seconds a fresh count stays highlighted

const video = $("video");
const overlay = $("overlay");
const pen = overlay.getContext("2d");
const site = await (await fetch("data/site.json")).json();

let lang = localStorage.getItem("lang") === "vi" ? "vi" : "en";
let source = null; // the sample clip, or { name, own: true }
let lines = []; // { name, a, b, counter, strip, marks, row }
const tracker = new Tracker();
let tracks = [];
let seen = 0; // media time of the last examined frame
let epoch = 0; // results from before a seek or a new video are dropped
let busy = false;
let ready = false;
const pace = new Pace();
let device = "";
let note = null;
let moved = false; // looking elsewhere while paused: the count stands until the video runs again
let wanted = !matchMedia("(prefers-reduced-motion: reduce)").matches; // start by itself, once

const fill = (text, values = {}) =>
  text.replace(/\{(\w+)\}/g, (_, k) => values[k] ?? "");
const say = (key, values) => {
  const text = STRINGS[lang][key] ?? key;
  return Array.isArray(text) ? text.map((one) => fill(one, values)) : fill(text, values);
};
const number = (v, digits = 0) =>
  v.toLocaleString(lang === "vi" ? "vi-VN" : "en-GB", { maximumFractionDigits: digits });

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

const lanes = new Lanes($("lanes"), {
  name: (group) => say(group),
  tell: (v) => say("vehicle", { what: say(v.label), name: v.line.name, t: number(v.t, 1), way: way(v.line, v.direction) }),
  pick(v) {
    if (source.live) return;
    video.pause();
    video.currentTime = v.at;
    $("stage").scrollIntoView({ block: "nearest", behavior: "smooth" });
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
  note = key && { key, values };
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
  seen = t;
  for (const line of lines) {
    Strip.follow(line.passes, tracks, line, t, video.videoHeight);
    if (moved) continue;
    // The mark keeps the passage it was counted in; a later one gets its own.
    for (const event of line.counter.update(tracks, t)) {
      const box = ahead(tracks.find((track) => track.id === event.id));
      const mark = { ...event, pass: line.passes.get(event.id), line, box, at: video.currentTime };
      line.marks.push(mark);
      lanes.add(mark, video, box);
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
  const film = make("div", "film", make("span", "tag", name), make("div", "roll", canvas));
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
    remove.addEventListener("click", () => {
      lines = lines.filter((l) => l !== line);
      lanes.keep((v) => v.line !== line);
      film.remove();
      line.grips.forEach((g) => g.remove());
      $("add").disabled = false;
      refresh();
      resize();
    });
    line.removeButton = remove;
    film.append(remove);
  }
  line.grips = [line.a, line.b].map((end) => grip(line, end));
  $("handles").append(...line.grips);
  $("films").append(film);
  lines.push(line);
  $("add").disabled = lines.length >= MAX_LINES;
  label(line);
}

function label(line) {
  line.grips.forEach((g) => g.setAttribute("aria-label", say("handle", line)));
  line.canvas.setAttribute("aria-label", say("film", line));
  line.removeButton?.setAttribute("aria-label", say("remove", line));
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
  lanes.keep((v) => v.line !== line);
  $("check").textContent = "";
  line.strip.reset(source?.live ? Infinity : video.duration);
  refresh();
}

function restart() {
  epoch += 1;
  tracker.reset();
  tracks = [];
  seen = 0;
  moved = false;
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

/** The video fills the scene; what does not fit is cut off at the top or bottom, away from the lines. */
function fit() {
  const [w, h] = [video.videoWidth, video.videoHeight];
  if (!w) return;
  $("stage").style.aspectRatio = `${w} / ${h}`;
  const [across, down] = [$("stage").clientWidth, $("stage").clientHeight];
  const high = Math.min((across * h) / w, w > h * 1.4 ? down / 0.74 : down);
  const spare = Math.max(0, high - down);
  const ends = (lines.length ? lines : [{ a: [0, h], b: [0, h] }]).flatMap((l) => [l.a[1], l.b[1]]).map((y) => (y / h) * high);
  const above = Math.min(spare, Math.max(0, Math.min(...ends) - 160, Math.max(...ends) - down + 24));
  const wide = (high * w) / h;
  Object.assign($("frame").style, {
    width: `${wide}px`,
    height: `${high}px`,
    left: `${(across - wide) / 2}px`,
    top: `${spare ? -above : down - high}px`,
  });
}

function resize() {
  const dpr = Math.min(devicePixelRatio || 1, 2);
  fit();
  overlay.width = Math.round(overlay.clientWidth * dpr);
  overlay.height = Math.round(overlay.clientHeight * dpr);
  const seconds = source?.live ? 0 : Math.min(video.duration || 0, 40);
  for (const { canvas, strip, counter } of lines) {
    canvas.style.minWidth = `${Math.round(seconds * 78)}px`; // vehicles keep their proportions
    const [w, h] = [Math.round(canvas.clientWidth * dpr), Math.round(canvas.clientHeight * dpr)];
    if (!w || (canvas.width === w && canvas.height === h)) continue;
    canvas.width = w;
    canvas.height = h;
    if (!counter.events.length) strip.reset(source?.live ? Infinity : video.duration);
  }
  place();
  paint();
}

function paint() {
  const scale = overlay.width / (video.videoWidth || 1);
  const px = overlay.width / (overlay.clientWidth || 1); // device pixels per CSS pixel
  const t = clock();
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
      ["rgba(20,22,25,0.5)", 11],
      ["#ffffff", 7],
    ]) {
      pen.strokeStyle = color;
      pen.lineWidth = width * px;
      pen.beginPath();
      pen.moveTo(...a);
      pen.lineTo(...b);
      pen.stroke();
    }
    if (lines.length > 1) {
      const edge = 14 * px;
      const x = Math.min(overlay.width - edge, Math.max(edge, b[0]));
      plate(pen, line.name, x, Math.max(24 * px, b[1] - 15 * px), 17 * px, "#0b4da2", "#ffffff");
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
  const { width, height } = canvas;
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
    const text = extra ? `${n + 1} ${say("over")}` : String(n + 1);
    plate(c, text, (x0 + x1) / 2, Math.max(19 * px, top - 2 * px), 13 * px, color);
  });
  if (line.result)
    for (const [when] of line.result.missed) {
      c.setLineDash([5 * px, 4 * px]);
      c.lineWidth = 2 * px;
      c.strokeStyle = "#ff8f7a";
      const x = strip.seen(when - 0.2);
      c.strokeRect(x, 2 * px, strip.seen(when + 0.2) - x, height - 4 * px);
      c.setLineDash([]);
      plate(c, say("miss"), strip.seen(when), height - 6 * px, 13 * px, "#ff8f7a");
    }
  const x = Math.min(width - px, strip.seen(t));
  c.fillStyle = "#ffd21f";
  c.fillRect(x, 0, 2 * px, height);
  canvas.setAttribute("aria-valuenow", t.toFixed(1));
  canvas.setAttribute("aria-valuemax", (strip.start + strip.span).toFixed(1));
  canvas.setAttribute("aria-valuetext", say("at", { t: number(t, 1), n: line.marks.length }));
  // On narrow screens the strip is wider than the page and follows the moment being shown.
  const roll = canvas.parentElement;
  if (!video.paused && roll.scrollWidth > roll.clientWidth)
    roll.scrollLeft = x / px - roll.clientWidth * 0.8;
}

// ---------- the tally ----------

/** On-screen angle of the way a vehicle goes when it counts as "forward". */
function heading({ a, b }) {
  return (Math.atan2(b[0] - a[0], -(b[1] - a[1])) * 180) / Math.PI;
}

/** Which way that is, in words. */
function way(line, direction) {
  const angle = heading(line) + (direction === "forward" ? 0 : 180);
  return say("ways")[((Math.round(angle / 90) % 4) + 4) % 4];
}

let shown = ""; // what the signs say now
function refresh() {
  const totals = lines.map((line) => line.counter.totals());
  const state = JSON.stringify([lang, lines.map((l) => [l.name, Math.round(heading(l))]), totals]);
  if (state !== shown) $("tally").replaceChildren(...lines.map((line, i) => signOf(line, totals[i])));
  shown = state;
  $("save").disabled = !lines.some((l) => l.marks.length);
  if (pace.cycles.length > 2) {
    const text = [say("speed", { device, ms: number(pace.cycle) })];
    if (!source.live && pace.rate < 0.95) text.push(say("slowed", { rate: number(pace.rate, 2) }));
    if (pace.unseen >= 0.5) text.push(say("unseen", { s: number(pace.unseen, 1) }));
    $("status").textContent = text.join("; ");
  }
}

const before = new WeakMap(); // the numbers a line's sign showed last, to light up the one that changed

/** A direction sign for one line: an arrow for each way, a number for each kind of vehicle. */
function signOf(line, totals) {
  const always = ["two-wheeler", "car", "bus", "truck"];
  const kinds = GROUPS.filter((g) => always.includes(g) || totals.forward[g] || totals.backward[g]);
  const old = before.get(line);
  before.set(line, totals);
  const head = kinds.map((g) => make("th", "", icon(ICONS[g]), make("span", "unseen", say(g))));
  const rows = ["backward", "forward"].map((direction) => {
    const arrow = icon("arrow-right");
    arrow.style.transform = `rotate(${heading(line) + (direction === "forward" ? 0 : 180)}deg)`;
    const cells = kinds.map((g) => {
      const n = totals[direction][g] ?? 0;
      return make("td", old && n > (old[direction][g] ?? 0) ? "new" : n ? "" : "none", number(n));
    });
    return make("tr", "", make("th", "", arrow, make("span", "unseen", way(line, direction))), ...cells);
  });
  const name = make("caption", "", make("span", "unseen", `${say("line", { name: "" })} `), line.name);
  return make("table", "sign", name, make("thead", "", make("tr", "", make("td"), ...head)), make("tbody", "", ...rows));
}

/** At the end of a sample clip, hold the count against the reference count. */
function finish() {
  const checked = lines.filter((l) => l.truth && !l.result);
  for (const line of checked) line.result = compare(line.counter.events, line.truth);
  const results = lines.map((l) => l.result).filter(Boolean);
  if (!results.length) return;
  for (const line of checked) {
    const wrong = new Set(line.result.extra.map((e) => `${e.id} ${e.t}`));
    lanes.mark((v) => v.line === line && wrong.has(`${v.id} ${v.t}`), say("over"));
  }
  const sum = (pickValue) => results.reduce((n, r) => n + pickValue(r), 0);
  $("check").textContent = say("checked", {
    truth: sum((r) => r.truth),
    hit: sum((r) => r.hit),
    missed: sum((r) => r.missed.length),
    extra: sum((r) => r.extra.length),
  });
  paint();
}

function table() {
  const rows = [["line", "seconds", "class", "direction"]];
  for (const line of lines)
    for (const e of line.counter.events) rows.push([line.name, e.t.toFixed(2), e.label, e.direction]);
  const blob = new Blob([rows.map((r) => r.join(",")).join("\n") + "\n"], { type: "text/csv" });
  const link = make("a");
  link.href = URL.createObjectURL(blob);
  link.download = "counts.csv";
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
  lanes.keep((v) => v.t <= video.currentTime);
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
  $("play").querySelector("span").textContent = say(running ? "pause" : "play");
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

function choices() {
  $("clips").replaceChildren(
    ...site.clips.map((clip) => {
      const image = make("img");
      image.src = clip.poster;
      image.alt = "";
      image.width = 320;
      image.height = 180;
      const button = make("button", "", image, make("span", "", clip.name[lang]));
      button.type = "button";
      button.dataset.id = clip.id;
      button.setAttribute("aria-pressed", String(source?.id === clip.id));
      button.addEventListener("click", () => {
        wanted = true;
        open(clip);
        scrollTo({ top: 0, behavior: "smooth" });
      });
      return button;
    }),
  );
  const chosen = $("models").querySelector("input:checked")?.value ?? site.models[0].id;
  const radios = site.models.map((model) => {
    const input = make("input");
    Object.assign(input, { type: "radio", name: "model", value: model.id, checked: model.id === chosen });
    input.addEventListener("change", () => start(model));
    return make("label", "", input, make("span", "", `${model.name[lang]} (${number(model.bytes / 1e6)} MB)`));
  });
  $("models").replaceChildren($("models").querySelector("legend"), ...radios);
  $("models").hidden = radios.length < 2;
}

function translate() {
  document.documentElement.lang = lang;
  document.title = say("title");
  document.querySelectorAll("[data-t]").forEach((el) => (el.textContent = say(el.dataset.t)));
  document.querySelectorAll("[data-label]").forEach((el) => el.setAttribute("aria-label", say(el.dataset.label)));
  $("lang").textContent = lang === "vi" ? "English" : "Tiếng Việt";
  $("lang").lang = lang === "vi" ? "en" : "vi";
  lines.forEach(label);
  lanes.translate();
  choices();
  buttons();
  refresh();
  $("measured").replaceChildren(...measured({ site, lang, say, number, make, icon, ICONS }));
  if (note) tell(note.key, note.values);
  if (lines.some((l) => l.result)) finish();
}

$("lang").addEventListener("click", () => {
  lang = lang === "vi" ? "en" : "vi";
  localStorage.setItem("lang", lang);
  translate();
});
addEventListener("resize", resize);
document.fonts?.ready.then(paint);

translate();
open(site.clips[0]);
start(site.models[0]);
