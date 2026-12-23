import assert from "node:assert/strict";
import { test } from "node:test";

import { Pace } from "../web/lib/pace.js";

/** Plays a video against a detector that takes `cost(n)` ms for frame n; returns the gaps. */
function play(cost, { seconds = 12, fps = 25 } = {}) {
  const pace = new Pace();
  const gaps = [];
  let [now, t, shown, rate, busy, n, last] = [0, 0, 0, 1, null, 0, null];
  while (t < seconds && now < 600_000) {
    if (busy && now >= busy.until) {
      pace.done(busy.t, now);
      if (last !== null) gaps.push(busy.t - last);
      last = busy.t;
      busy = null;
      rate = pace.rate;
    }
    shown = Math.floor(t * fps) / fps; // the frame on screen
    if (!busy && shown !== pace.asked) {
      pace.ask(shown, now);
      busy = { t: shown, until: now + cost(n++) };
    }
    if (busy && pace.ahead(shown)) rate = 0;
    now += 4;
    t += 0.004 * rate;
  }
  return { gaps, pace, now };
}

test("a fast detector leaves the video at full speed", () => {
  const { pace, now } = play(() => 40);
  assert.equal(pace.rate, 1);
  assert.ok(now < 12_500);
});

test("no gap is too long, however slow the detector is", () => {
  for (const ms of [100, 220, 500, 900, 2500]) {
    const { gaps, pace } = play(() => ms, { seconds: 6 });
    assert.ok(Math.max(...gaps) <= 0.161, `${ms} ms: ${Math.max(...gaps)}`);
    assert.equal(pace.unseen, 0);
  }
});

test("a sudden slow frame does not open a gap", () => {
  const { gaps } = play((n) => (n % 9 === 5 ? 1500 : 60));
  assert.ok(Math.max(...gaps) <= 0.161, String(Math.max(...gaps)));
});

test("video that nobody examined is reported, a jump is not", () => {
  const pace = new Pace();
  const examine = (t, now) => (pace.ask(t, now), pace.done(t, now + 50));
  examine(0, 0);
  examine(0.1, 100);
  examine(1.6, 1600); // a camera cannot be held
  assert.equal(pace.unseen.toFixed(1), "1.5");
  pace.jump();
  examine(9, 3000);
  assert.equal(pace.unseen.toFixed(1), "1.5");
  pace.restart();
  assert.equal(pace.unseen, 0);
});
