"""Paired bootstrap over images: is detector A better than detector B on one group?

python scripts/compare_detectors.py --labels val.json --a a.json --b b.json
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
from eval_detector import GROUPS, evaluate, load_truth


class Curve:
    """Detections of one group, sorted once, so that AP is cheap for any image weights."""

    def __init__(self, ev, group: str):
        k, n = GROUPS.index(group), len(ev.params.imgIds)
        cells = ev.evalImgs[k * len(ev.params.areaRng) * n :][:n]  # area "all"
        self.positives = np.zeros(n)
        score, image, match, ignore = [], [], [], []
        for i, c in enumerate(cells):
            if c is None:
                continue
            self.positives[i] = np.sum(np.asarray(c["gtIgnore"]) == 0)
            score.append(c["dtScores"])
            image.append(np.full(len(c["dtScores"]), i))
            match.append(np.asarray(c["dtMatches"]) > 0)
            ignore.append(np.asarray(c["dtIgnore"], bool))
        order = np.argsort(-np.concatenate(score), kind="mergesort")
        self.image = np.concatenate(image)[order]
        match = np.concatenate(match, 1)[:, order]
        ignore = np.concatenate(ignore, 1)[:, order]
        self.tp, self.fp = match & ~ignore, ~match & ~ignore
        self.grid = ev.params.recThrs

    def ap(self, weight: np.ndarray) -> float:
        w, total = weight[self.image], weight @ self.positives
        out = []
        for tp, fp in zip(self.tp, self.fp, strict=True):
            tp, fp = np.cumsum(w * tp), np.cumsum(w * fp)
            precision = tp / np.maximum(tp + fp, 1e-9)
            precision = np.maximum.accumulate(precision[::-1])[::-1]
            at = np.searchsorted(tp / total, self.grid, side="left")
            out.append(np.append(precision, 0)[at].mean())
        return float(np.mean(out))


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--labels", type=Path, required=True)
    p.add_argument("--exclude", type=Path)
    p.add_argument("--a", type=Path, required=True)
    p.add_argument("--b", type=Path, required=True)
    p.add_argument("--group", choices=GROUPS, default="two-wheeler")
    p.add_argument("--rounds", type=int, default=1000)
    p.add_argument("--seed", type=int, default=0)
    a = p.parse_args()

    gt = load_truth(a.labels, 0, a.exclude)
    one, two = (Curve(evaluate(gt, json.loads(f.read_text())), a.group) for f in (a.a, a.b))
    n = len(one.positives)
    rng = np.random.default_rng(a.seed)
    gaps = []
    for _ in range(a.rounds):
        w = np.bincount(rng.integers(0, n, n), minlength=n).astype(float)
        gaps.append(one.ap(w) - two.ap(w))
    full = np.ones(n)
    low, high = np.percentile(gaps, [2.5, 97.5])
    report = {
        "group": a.group,
        "images": n,
        "a": round(one.ap(full), 4),
        "b": round(two.ap(full), 4),
        "difference": round(one.ap(full) - two.ap(full), 4),
        "interval_95": [round(float(low), 4), round(float(high), 4)],
        "rounds": a.rounds,
    }
    print(json.dumps(report))


if __name__ == "__main__":
    main()
