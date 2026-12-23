// Compares automatic crossings with a reference count, one vehicle at a time.

import { assign } from "./tracker.js";

const TOLERANCE = 0.7; // seconds between the hand-noted and the automatic crossing

/**
 * A missed vehicle and a false one do not cancel out here, as they would in a plain total.
 *
 * @param {{t:number, label:string, direction:string}[]} events automatic crossings
 * @param {{from:number, until:number, events:[number,string,string][]}} truth reference count
 */
export function compare(events, truth) {
  const found = events.filter((e) => e.t >= truth.from && e.t <= truth.until);
  const cost = truth.events.map(([t, group, direction]) =>
    found.map((e) => {
      const gap = Math.abs(e.t - t);
      if (e.direction !== direction || gap > TOLERANCE) return 1e3;
      return gap + (e.label === group ? 0 : TOLERANCE); // of two close vehicles, take the like one
    }),
  );
  const pairs = assign(cost).map((j, i) => (j >= 0 && cost[i][j] < 1e3 ? found[j] : null));
  const taken = new Set(pairs);
  return {
    truth: truth.events.length,
    counted: found.length,
    hit: pairs.filter(Boolean).length,
    right: pairs.filter((e, i) => e && e.label === truth.events[i][1]).length,
    missed: truth.events.filter((_, i) => !pairs[i]),
    extra: found.filter((e) => !taken.has(e)),
  };
}
