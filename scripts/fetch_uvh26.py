"""Download a reproducible sample of UVH-26 and keep a downsized copy.

The full set is about 90 GB of 1080p PNG files. The detectors read 384 to 640 px
inputs, so each image is shrunk to a 1280 px long side and stored as JPEG. The
original PNG is never written to disk.

    python scripts/fetch_uvh26.py --root /data/uvh26 --split val --limit 600
"""

from __future__ import annotations

import argparse
import io
import json
import random
import re
import ssl
import sys
import threading
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

import certifi
from PIL import Image

REPO = "iisc-aim/UVH-26"
REVISION = "59f82c57821e8a54dc40bc1f42e83909dbad0b70"
BASE = f"https://huggingface.co/datasets/{REPO}/resolve/{REVISION}"
TLS = ssl.create_default_context(cafile=certifi.where())
SPLITS = {"train": "UVH-26-Train", "val": "UVH-26-Val"}


class Pace:
    """Space requests evenly; the Hub allows 3,000 downloads per 5 minutes and address."""

    def __init__(self, per_second: float):
        self.gap = 1 / per_second
        self.lock = threading.Lock()
        self.next = 0.0

    def wait(self) -> None:
        with self.lock:
            now = time.monotonic()
            turn = max(self.next, now)
            self.next = turn + self.gap
        time.sleep(turn - now)

    def pause(self, seconds: float) -> None:
        with self.lock:
            self.next = max(self.next, time.monotonic() + seconds)


PACE = Pace(9)


def get(url: str, tries: int = 6) -> bytes:
    for attempt in range(tries):
        PACE.wait()
        try:
            with urllib.request.urlopen(url, timeout=60, context=TLS) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            if e.code != 429 and e.code < 500 or attempt == tries - 1:
                raise
            left = re.search(r"t=(\d+)", e.headers.get("ratelimit", ""))
            PACE.pause(int(left[1]) + 1 if left else 30)
        except OSError:
            if attempt == tries - 1:
                raise
            time.sleep(2 * 2**attempt)
    raise AssertionError("unreachable")


def cached_json(path: Path, url: str) -> dict:
    if not path.exists():
        path.write_bytes(get(url))
    return json.loads(path.read_text())


def save_small(url: str, out: Path, long_side: int) -> None:
    img = Image.open(io.BytesIO(get(url))).convert("RGB")
    img.thumbnail((long_side, long_side), Image.Resampling.LANCZOS)
    tmp = out.with_suffix(".part")
    img.save(tmp, "JPEG", quality=92, subsampling=0)
    tmp.rename(out)


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--root", type=Path, required=True)
    p.add_argument("--split", choices=SPLITS, default="val")
    p.add_argument("--limit", type=int, default=0, help="0 keeps every image")
    p.add_argument("--seed", type=int, default=0)
    p.add_argument("--long-side", type=int, default=1280)
    p.add_argument("--workers", type=int, default=8)
    a = p.parse_args()

    folder = SPLITS[a.split]
    a.root.mkdir(parents=True, exist_ok=True)
    tree = cached_json(
        a.root / "tree.json",
        f"https://huggingface.co/api/datasets/{REPO}/revision/{REVISION}?blobs=true",
    )
    name = folder.removeprefix("UVH-26-")
    labels = cached_json(a.root / f"{a.split}.json", f"{BASE}/{folder}/UVH-26-MV-{name}.json")
    # File names are unique across the dataset, the sub-folder is only for size.
    remote = {
        Path(f["rfilename"]).name: f["rfilename"]
        for f in tree["siblings"]
        if f["rfilename"].startswith(f"{folder}/data/")
    }

    images = sorted(labels["images"], key=lambda i: i["id"])
    missing = [i["file_name"] for i in images if Path(i["file_name"]).name not in remote]
    if missing:
        print(f"{len(missing)} labelled images are not in the repository", file=sys.stderr)
        images = [i for i in images if Path(i["file_name"]).name in remote]
    if a.limit:
        images = random.Random(a.seed).sample(images, a.limit)

    out = a.root / a.split
    out.mkdir(exist_ok=True)
    todo = {}
    for i in images:
        src = Path(i["file_name"]).name
        dst = out / f"{Path(src).stem}.jpg"
        if not dst.exists():
            todo[src] = dst

    failed = 0
    start = time.time()
    with ThreadPoolExecutor(a.workers) as pool:
        jobs = {
            pool.submit(save_small, f"{BASE}/{remote[s]}", d, a.long_side): s
            for s, d in todo.items()
        }
        for n, job in enumerate(as_completed(jobs), 1):
            if job.exception():
                failed += 1
                print(f"failed {jobs[job]}: {job.exception()}", file=sys.stderr)
            if n % 500 == 0 or n == len(jobs):
                print(f"{n}/{len(jobs)} in {time.time() - start:.0f}s", flush=True)

    # A label file for exactly this sample; boxes stay in original pixels.
    keep = {i["id"] for i in images}
    subset = {
        "images": [
            {**i, "file_name": f"{Path(i['file_name']).stem}.jpg"}
            for i in sorted(images, key=lambda i: i["id"])
        ],
        "annotations": [x for x in labels["annotations"] if x["image_id"] in keep],
        "categories": labels["categories"],
    }
    tag = f"{a.split}_{len(images)}_seed{a.seed}"
    (a.root / f"{tag}.json").write_text(json.dumps(subset))
    print(f"{tag}: {len(images)} images, {len(subset['annotations'])} boxes, {failed} failed")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
