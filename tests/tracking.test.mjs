import assert from "node:assert/strict";
import { test } from "node:test";
import { pick } from "../web/lib/boxes.js";
import { LineCounter, intersects } from "../web/lib/counter.js";
import { compare } from "../web/lib/score.js";
import { Tracker, assign, bufferedIou } from "../web/lib/tracker.js";

const bike = (x, y, score = 0.9, label = "two-wheeler") => ({ box: [x, y, 40, 80], score, label });

function run(frames, tracker = new Tracker(), counter = new LineCounter([0, 300], [1000, 300])) {
  const ids = new Set();
  for (const [t, dets] of frames) {
    const live = tracker.update(dets, t);
    live.forEach((k) => ids.add(k.id));
    counter.update(live, t);
  }
  return { ids, counter };
}

test("assignment is optimal where a greedy choice is not", () => {
  assert.deepEqual(assign([[1, 2], [1, 9]]), [1, 0]);
  assert.deepEqual(assign([[1, 2], [2, 9], [0, 9]]), [1, -1, 0]);
  assert.deepEqual(assign([]), []);
  assert.deepEqual(assign([[], []]), [-1, -1]);
});

test("assignment matches brute force on random matrices", () => {
  let seed = 7;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const best = (c, used = 0, r = 0) => {
    if (r === c.length) return 0;
    let m = Infinity;
    for (let j = 0; j < c[0].length; j++)
      if (!(used & (1 << j))) m = Math.min(m, c[r][j] + best(c, used | (1 << j), r + 1));
    return m;
  };
  for (let n = 0; n < 200; n++) {
    const rows = 1 + Math.floor(rand() * 5);
    const cols = rows + Math.floor(rand() * 3);
    const c = Array.from({ length: rows }, () => Array.from({ length: cols }, rand));
    const got = assign(c);
    assert.equal(new Set(got).size, rows);
    const sum = got.reduce((s, j, i) => s + c[i][j], 0);
    assert.ok(Math.abs(sum - best(c)) < 1e-9);
  }
});

test("buffered IoU links small boxes that no longer overlap", () => {
  assert.equal(bufferedIou([0, 0, 10, 10], [12, 0, 10, 10]), 0);
  assert.ok(bufferedIou([0, 0, 10, 10], [12, 0, 10, 10], 0.3) > 0.1);
  assert.equal(bufferedIou([5, 5, 10, 10], [5, 5, 10, 10]), 1);
});

test("one vehicle keeps one id and is counted once", () => {
  const { ids, counter } = run(Array.from({ length: 40 }, (_, i) => [i / 20, [bike(500, 100 + i * 10)]]));
  assert.equal(ids.size, 1);
  assert.deepEqual(counter.totals(), { forward: { "two-wheeler": 1 }, backward: {} });
});

test("the count does not change when frames are dropped at random", () => {
  const all = Array.from({ length: 120 }, (_, i) => [i / 30, [bike(300, 60 + i * 4), bike(600, 540 - i * 4)]]);
  const some = all.filter((_, i) => i % 7 !== 0 && i % 3 !== 1 && i % 11 !== 5);
  for (const frames of [all, some]) {
    const { ids, counter } = run(frames);
    assert.equal(ids.size, 2);
    assert.deepEqual(counter.totals(), {
      forward: { "two-wheeler": 1 },
      backward: { "two-wheeler": 1 },
    });
  }
});

test("a short occlusion on the line does not split or lose the vehicle", () => {
  const frames = Array.from({ length: 60 }, (_, i) => [i / 30, i > 22 && i < 34 ? [] : [bike(500, 100 + i * 6)]]);
  const { ids, counter } = run(frames);
  assert.equal(ids.size, 1);
  assert.equal(counter.events.length, 1);
});

test("a vehicle that waits on the line is not counted repeatedly", () => {
  const { counter } = run(
    Array.from({ length: 200 }, (_, i) => [i / 30, [bike(500, Math.min(100 + i * 4, 260) + (i % 2 ? 3 : -3))]]),
  );
  assert.ok(counter.events.length <= 1);
});

test("passing beside the end of the line is not a crossing", () => {
  const counter = new LineCounter([0, 300], [200, 300]);
  run(Array.from({ length: 40 }, (_, i) => [i / 20, [bike(500, 100 + i * 10)]]), new Tracker(), counter);
  assert.equal(counter.events.length, 0);
  assert.equal(intersects([0, 0], [0, 10], [5, 5], [9, 5]), false);
});

test("weak detections continue a track but never start one", () => {
  assert.equal(run(Array.from({ length: 30 }, (_, i) => [i / 30, [bike(500, 100 + i * 6, 0.2)]])).ids.size, 0);
  const mixed = Array.from({ length: 60 }, (_, i) => [i / 30, [bike(500, 100 + i * 6, i > 15 ? 0.2 : 0.9)]]);
  assert.equal(run(mixed).ids.size, 1);
  assert.equal(run(mixed).counter.events.length, 1);
});

test("one wrong class label does not rename a vehicle", () => {
  const { counter } = run(
    Array.from({ length: 40 }, (_, i) => [i / 20, [bike(500, 100 + i * 10, 0.9, i % 9 === 4 ? "car" : "two-wheeler")]]),
  );
  assert.deepEqual(counter.totals().forward, { "two-wheeler": 1 });
});

test("rewinding the video starts a new tracking session", () => {
  const tracker = new Tracker();
  for (let i = 0; i < 10; i++) tracker.update([bike(500, 100 + i * 10)], i / 20);
  assert.equal(tracker.update([bike(500, 100)], 0).length, 0);
  assert.equal(tracker.tracks.length, 1);
});

test("a crossing is timed at the line, not when the vehicle is clear of it", () => {
  const counter = new LineCounter([0, 100], [200, 100], 0.5);
  const at = (y) => [{ id: 1, label: "car", box: [50, y - 20, 30, 40] }];
  const events = [80, 90, 110, 130].flatMap((y, n) => counter.update(at(y), n));
  assert.equal(events.length, 1);
  assert.equal(events[0].t, 1.5);
});

test("a missed vehicle and a false one do not cancel out", () => {
  const truth = { from: 0, until: 9, events: [[1, "car", "forward"], [5, "bus", "forward"]] };
  const events = [
    { t: 1.1, label: "car", direction: "forward" },
    { t: 3, label: "car", direction: "forward" },
  ];
  const s = compare(events, truth);
  assert.deepEqual([s.truth, s.counted, s.hit], [2, 2, 1]);
  assert.deepEqual(s.missed, [[5, "bus", "forward"]]);
  assert.equal(s.extra[0].t, 3);
});

test("one vehicle seen as two classes stays one box", () => {
  const low = -9;
  const logits = Float32Array.from([
    ...[low, low, 2, low, 1, low], // car
    ...[low, low, low, low, 1.5, low], // the same van, as a truck
    ...[1, low, low, low, low, low], // a motorbike elsewhere
  ]);
  const boxes = Float32Array.from([
    ...[0.5, 0.5, 0.2, 0.2],
    ...[0.5, 0.505, 0.2, 0.2],
    ...[0.1, 0.1, 0.05, 0.1],
  ]);
  const dets = pick(logits, boxes, 1000, 500);
  assert.deepEqual(dets.map((d) => d.label), ["car", "two-wheeler"]);
  assert.deepEqual(dets[1].box.map(Math.round), [100, 50, 50, 50]);
});
