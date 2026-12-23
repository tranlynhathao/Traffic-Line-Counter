"""Slit scan of a counting line: one row of the picture per video frame.

Every vehicle that crosses the line leaves one distinct shape, which makes manual counting
reliable. Two slits a few pixels apart are shown side by side; the slit on which a shape
appears first tells the direction of travel.

    python scripts/line_scan.py --clip clips/39119259.mp4 --lines eval/lines.json --out scans
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import cv2
import numpy as np


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--clip", type=Path, required=True)
    p.add_argument("--lines", type=Path, required=True)
    p.add_argument("--out", type=Path, required=True)
    p.add_argument("--offset", type=float, default=14, help="pixels between the two slits")
    p.add_argument("--row", type=int, default=4, help="picture rows per frame")
    p.add_argument("--zoom", type=float, default=1.8)
    a = p.parse_args()
    a.out.mkdir(parents=True, exist_ok=True)

    slits, rows = {}, {}
    for name, seg in json.loads(a.lines.read_text())[a.clip.stem].items():
        p0, p1 = np.float32(seg["a"]), np.float32(seg["b"])
        n = int(np.hypot(*(p1 - p0)) * a.zoom)
        t = np.linspace(0, 1, n, dtype=np.float32)[:, None]
        normal = np.float32([-(p1 - p0)[1], (p1 - p0)[0]]) / np.hypot(*(p1 - p0))
        for side in (-1, 1):
            key = (name, side)
            slits[key] = p0 + (p1 - p0) * t + normal * side * a.offset / 2
            rows[key] = []
    video = cv2.VideoCapture(str(a.clip))
    fps = video.get(cv2.CAP_PROP_FPS)
    while True:
        ok, frame = video.read()
        if not ok:
            break
        for key, pts in slits.items():
            line = cv2.remap(frame, pts[None, :, 0], pts[None, :, 1], cv2.INTER_LINEAR)
            rows[key].append(line[0])

    for name in {k[0] for k in slits}:
        views = []
        for side in (-1, 1):
            img = np.stack(rows[name, side]).repeat(a.row, 0)
            for f in range(0, len(rows[name, side]), round(fps)):
                cv2.line(img, (0, f * a.row), (14, f * a.row), (0, 255, 255), 2)
                cv2.putText(img, f"{f / fps:.0f}s", (18, f * a.row + 12), 0, 0.45, (0, 255, 255), 1)
            views.append(img)
        gap = np.full((views[0].shape[0], 12, 3), 255, np.uint8)
        cv2.imwrite(str(a.out / f"{a.clip.stem}_{name}.png"), np.hstack([views[0], gap, views[1]]))


if __name__ == "__main__":
    main()
