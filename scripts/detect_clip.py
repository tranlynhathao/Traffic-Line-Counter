"""Run a detector over a fixed-camera clip and store the boxes of every frame.

The counting code is JavaScript, shared with the web page. This file produces its input,
so the counting error is measured on the same tracker that visitors run.

    python scripts/detect_clip.py --model models/dfine_s.onnx --classes groups \
        --clip clips/39119259.mp4 --out detections/dfine_s/39119259.json
"""

from __future__ import annotations

import argparse
import json
import time
from pathlib import Path

import cv2
import numpy as np
import onnxruntime as ort
from eval_detector import GROUPS, UVH

# Output classes of the detectors published by the dataset authors.
NAMES = ["Hatchback", "Sedan", "SUV", "MUV", "Bus", "Truck", "Three-wheeler", "Two-wheeler"]
NAMES += ["LCV", "Mini-bus", "Tempo-traveller", "Bicycle", "Van", "Others"]
CLASSES = {
    "groups": list(GROUPS),
    "uvh": [UVH.get(n) for n in NAMES],
    "uvh1": [None, *(UVH.get(n) for n in NAMES)],  # class 0 is unused
}


def pick(prob: np.ndarray, boxes: np.ndarray, names: list, floor: float, nms: float) -> list:
    """Best road-user group per query, then suppression across groups.

    A van scored as both car and truck would otherwise start two tracks.
    """
    keep = [i for i, n in enumerate(names) if n]
    prob = prob[:, keep]
    label = prob.argmax(1)
    score = prob.max(1)
    order = np.flatnonzero(score >= floor)
    if not len(order):
        return []
    x = boxes[order]
    corner = np.stack([x[:, 0] - x[:, 2] / 2, x[:, 1] - x[:, 3] / 2, x[:, 2], x[:, 3]], 1)
    # NMSBoxes works in whole units, so give it a grid finer than a pixel.
    best = cv2.dnn.NMSBoxes((corner * 10000).tolist(), score[order].tolist(), floor, nms)
    out = []
    for i in np.asarray(best, int).ravel():
        q = order[i]
        out.append([*(round(float(v), 5) for v in boxes[q]), round(float(score[q]), 3)])
        out[-1].append(GROUPS.index(names[keep[label[q]]]))
    return out


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--model", required=True)
    p.add_argument("--classes", choices=CLASSES, default="groups")
    p.add_argument("--probabilities", action="store_true", help="scores need no sigmoid")
    p.add_argument("--clip", type=Path, required=True)
    p.add_argument("--out", type=Path, required=True)
    p.add_argument("--size", type=int, default=640)
    p.add_argument("--floor", type=float, default=0.1)
    p.add_argument("--nms", type=float, default=0.7)
    p.add_argument("--threads", type=int, default=4)
    a = p.parse_args()

    opt = ort.SessionOptions()
    opt.intra_op_num_threads = a.threads
    session = ort.InferenceSession(a.model, opt, providers=["CPUExecutionProvider"])
    video = cv2.VideoCapture(str(a.clip))
    fps = video.get(cv2.CAP_PROP_FPS)
    size = [int(video.get(k)) for k in (cv2.CAP_PROP_FRAME_WIDTH, cv2.CAP_PROP_FRAME_HEIGHT)]
    frames, began = [], time.time()
    while True:
        ok, bgr = video.read()
        if not ok:
            break
        x = cv2.resize(cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB), (a.size, a.size))
        x = (x.astype(np.float32) / 255).transpose(2, 0, 1)[None]
        scores, boxes = session.run(["logits", "pred_boxes"], {"pixel_values": x})
        prob = scores[0] if a.probabilities else 1 / (1 + np.exp(-scores[0]))
        frames.append(pick(prob, boxes[0], CLASSES[a.classes], a.floor, a.nms))
    a.out.parent.mkdir(parents=True, exist_ok=True)
    record = {
        "clip": a.clip.stem,
        "model": Path(a.model).stem,
        "fps": fps,
        "size": size,
        "groups": GROUPS,
        "format": "cx, cy, w, h (share of the frame), score, group",
        "frames": frames,
    }
    a.out.write_text(json.dumps(record, separators=(",", ":")))
    rate = len(frames) / (time.time() - began)
    boxes = sum(map(len, frames)) / max(len(frames), 1)
    print(f"{a.out}: {len(frames)} frames, {boxes:.1f} boxes per frame, {rate:.1f} frames/s")


if __name__ == "__main__":
    main()
