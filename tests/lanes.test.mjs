import assert from "node:assert/strict";
import { test } from "node:test";
import { cutout, queue } from "../web/lib/lanes.js";

test("a cutout keeps some road around the vehicle and stays inside the frame", () => {
  assert.deepEqual(cutout([100, 100, 50, 40], 1280, 720, 0.1), [70, 76, 60, 48]);
  assert.deepEqual(cutout([10, 710, 40, 40], 1280, 720, 0), [0, 690, 30, 30]);
});

test("vehicles stand apart while there is room and overlap evenly when there is none", () => {
  assert.deepEqual(queue([30, 50, 30], 400, 5), [0, 35, 90]);
  const full = queue(new Array(20).fill(50), 400);
  assert.equal(Math.round(full.at(-1) + 50), 400);
  assert.equal(new Set(full.map((x, i) => (i ? Math.round(x - full[i - 1]) : 18))).size, 1);
  assert.deepEqual(queue([], 400), []);
});
