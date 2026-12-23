"""Turn hand-held street clips into fixed-camera clips for counting.

A counting line is drawn once, so the road must stay still under it. Every frame is
aligned to the first one with background features (RANSAC ignores the moving vehicles),
then all frames are cropped to the area that is visible throughout the clip.

    python scripts/prepare_clips.py --source video_raw --out clips 39119259 13275193
"""

from __future__ import annotations

import argparse
import json
import subprocess
from collections.abc import Iterator
from pathlib import Path

import cv2
import numpy as np

WORK = 960  # width used to estimate motion


def probe(path: Path, fps: float) -> tuple[int, int, float]:
    """Decoded size (at most 1920 px on the long side) and a constant frame rate."""
    cmd = ["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries"]
    cmd += ["stream=width,height,avg_frame_rate", "-of", "json", str(path)]
    out = subprocess.run(cmd, capture_output=True, text=True, check=True).stdout
    s = json.loads(out)["streams"][0]
    num, den = map(int, s["avg_frame_rate"].split("/"))
    scale = min(1.0, 1920 / max(s["width"], s["height"]))
    w, h = (int(s[k] * scale) // 2 * 2 for k in ("width", "height"))
    return w, h, min(fps, num / den)


def stream(path: Path, w: int, h: int, rate: float) -> Iterator[np.ndarray]:
    """Yield one frame at a time: a whole decoded clip would take gigabytes of memory."""
    cmd = ["ffmpeg", "-v", "error", "-threads", "3", "-i", str(path)]
    cmd += ["-vf", f"fps={rate},scale={w}:{h}:flags=area", "-pix_fmt", "bgr24"]
    with subprocess.Popen([*cmd, "-f", "rawvideo", "-"], stdout=subprocess.PIPE) as p:
        while len(raw := p.stdout.read(w * h * 3)) == w * h * 3:
            yield np.frombuffer(raw, np.uint8).reshape(h, w, 3)
    if p.returncode:
        raise SystemExit(f"{path}: decoding failed")


def motions(frames: Iterator[np.ndarray], w: int) -> np.ndarray:
    """Transform of each frame back onto the first, as 3x3 matrices in full pixels."""
    k = WORK / w
    # ORB corners cluster on vehicles in dense traffic; SIFT with a ratio test stays on
    # buildings, poles and road markings.
    sift = cv2.SIFT_create(3000)
    match = cv2.BFMatcher(cv2.NORM_L2)

    def features(f: np.ndarray):
        small = cv2.resize(f, None, fx=k, fy=k, interpolation=cv2.INTER_AREA)
        return sift.detectAndCompute(cv2.cvtColor(small, cv2.COLOR_BGR2GRAY), None)

    ref_pts = ref_desc = None
    out = []
    for f in frames:
        pts, desc = features(f)
        if ref_pts is None:
            ref_pts, ref_desc = pts, desc
        near = match.knnMatch(desc, ref_desc, k=2)
        pairs = [a for a, b in near if a.distance < 0.75 * b.distance]
        src = np.float32([pts[m.queryIdx].pt for m in pairs]) / k
        dst = np.float32([ref_pts[m.trainIdx].pt for m in pairs]) / k
        m, good = cv2.findHomography(src, dst, cv2.USAC_MAGSAC, 2.0 / k)
        if m is None or good.sum() < max(60, 0.3 * len(pairs)):
            raise SystemExit(f"frame {len(out)} cannot be aligned, the camera moves too much")
        out.append(m)
    m = np.stack(out)
    # Smooth over five frames: single-frame estimates tremble by a fraction of a pixel.
    pad = np.concatenate([m[:1].repeat(2, 0), m, m[-1:].repeat(2, 0)])
    return np.stack([pad[i : i + 5].mean(0) for i in range(len(m))])


def visible(m: np.ndarray, w: int, h: int) -> tuple[int, int, int, int]:
    """Largest centred crop with the source aspect ratio that every frame covers."""
    mask = np.full((h, w), 255, np.uint8)
    for a in m[:: max(len(m) // 40, 1)]:
        mask &= cv2.warpPerspective(np.full((h, w), 255, np.uint8), a, (w, h))
    best = (0, 0, 0, 0)
    for share in np.arange(1.0, 0.5, -0.01):
        cw, ch = int(w * share) // 2 * 2, int(h * share) // 2 * 2
        for x in range(0, w - cw + 1, 8):
            for y in range(0, h - ch + 1, 8):
                corners = mask[[y, y, y + ch - 1, y + ch - 1], [x, x + cw - 1, x, x + cw - 1]]
                if corners.all() and mask[y : y + ch, x : x + cw].all():
                    return x, y, cw, ch
    return best


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("clips", nargs="+")
    p.add_argument("--source", type=Path, required=True)
    p.add_argument("--out", type=Path, required=True)
    p.add_argument("--fps", type=float, default=30)
    p.add_argument("--long-side", type=int, default=1280)
    a = p.parse_args()
    a.out.mkdir(parents=True, exist_ok=True)
    cv2.setNumThreads(3)

    for clip in a.clips:
        source = a.source / f"{clip}.mp4"
        w, h, rate = probe(source, a.fps)
        m = motions(stream(source, w, h, rate), w)
        x, y, cw, ch = visible(m, w, h)
        if not cw:
            raise SystemExit(f"{clip}: no area stays visible for the whole clip")
        scale = min(1.0, a.long_side / max(cw, ch))
        ow, oh = int(cw * scale) // 2 * 2, int(ch * scale) // 2 * 2
        out = a.out / f"{clip}.mp4"
        enc = subprocess.Popen(
            ["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "bgr24"]
            + ["-s", f"{ow}x{oh}", "-r", f"{rate}", "-i", "-", "-threads", "3"]
            + ["-c:v", "libx264", "-crf", "20", "-preset", "medium", "-pix_fmt", "yuv420p"]
            + ["-movflags", "+faststart", "-an", "-map_metadata", "-1", str(out)],
            stdin=subprocess.PIPE,
        )
        for f, t in zip(stream(source, w, h, rate), m, strict=True):
            still = cv2.warpPerspective(f, t, (w, h), flags=cv2.INTER_LINEAR)
            view = still[y : y + ch, x : x + cw]
            enc.stdin.write(cv2.resize(view, (ow, oh), interpolation=cv2.INTER_AREA).tobytes())
        enc.stdin.close()
        if enc.wait():
            raise SystemExit(f"{clip}: encoding failed")
        print(
            f"{clip}: {len(m)} frames at {rate:.2f} fps, {ow}x{oh}, "
            f"kept {cw / w:.0%} of the width, {out.stat().st_size / 1e6:.1f} MB",
            flush=True,
        )


if __name__ == "__main__":
    main()
