import assert from "node:assert/strict";
import { test } from "node:test";

import { Strip } from "../web/lib/strip.js";

const line = { a: [100, 200], b: [100, 0] };
const at = (x, id = 1) => [{ id, box: [x, 150, 40, 60] }];

test("a passage lasts while the box lies across the line", () => {
  const passes = new Map();
  for (const [t, x] of [[0, 60], [0.1, 85], [0.2, 100], [0.3, 115], [0.4, 140]])
    Strip.follow(passes, at(x), line, t, 400);
  assert.deepEqual([passes.get(1).t0, passes.get(1).t1], [0.1, 0.3]);
});

test("touching the line again later is a new passage and leaves the first as it was", () => {
  const passes = new Map();
  Strip.follow(passes, at(100), line, 1, 400);
  const first = passes.get(1);
  Strip.follow(passes, at(200), line, 1.5, 400);
  Strip.follow(passes, at(100), line, 5, 400);
  assert.equal(first.t1, 1);
  assert.deepEqual([passes.get(1).t0, passes.get(1).t1], [5, 5]);
});

test("the direction in which a line was drawn does not change the picture", () => {
  const [one, two] = [new Map(), new Map()];
  Strip.follow(one, at(100), line, 0, 400);
  Strip.follow(two, at(100), { a: line.b, b: line.a }, 0, 400);
  assert.deepEqual(one.get(1), two.get(1));
});
