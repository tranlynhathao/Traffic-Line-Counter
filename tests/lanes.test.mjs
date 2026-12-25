import assert from "node:assert/strict";
import { test } from "node:test";
import { cutout, inside } from "../web/lib/lanes.js";

test("a cutout keeps some road around the vehicle and stays inside the frame", () => {
  assert.deepEqual(cutout([100, 100, 50, 40], 1280, 720, 0.1), [70, 76, 60, 48]);
  assert.deepEqual(cutout([10, 710, 40, 40], 1280, 720, 0), [0, 690, 30, 30]);
});

test("a picture is shown whole and in the middle of its place", () => {
  assert.deepEqual(inside(60, 48, 144, 96), [12, 0, 120, 96]);
  assert.deepEqual(inside(300, 100, 144, 96), [0, 24, 144, 48]);
});
