"""Score an ONNX detector on a UVH-26 sample with COCO mAP over road-user groups.

UVH-26 has 14 classes and COCO has 80, so both are mapped to the groups a traffic
count needs. UVH-26 draws one box around a two-wheeler and its rider, while a COCO
model returns two boxes; --merge-riders joins them so that the pretrained model is
not penalised for a labelling convention. Vehicles the annotators could only call
"Others" are ignore regions: finding one is neither right nor wrong.

    python scripts/eval_detector.py --model rfdetr_n.onnx --config rfdetr_n.config.json \
        --size 384 --normalize --labels val_600_seed0.json --images val --merge-riders
"""

from __future__ import annotations

import argparse
import contextlib
import io
import json
import time
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import cv2
import numpy as np
import onnxruntime as ort
from pycocotools.coco import COCO
from pycocotools.cocoeval import COCOeval

GROUPS = ["two-wheeler", "bicycle", "car", "bus", "truck", "three-wheeler"]
UVH = {
    "Two-wheeler": "two-wheeler",
    "Bicycle": "bicycle",
    "Hatchback": "car",
    "Sedan": "car",
    "SUV": "car",
    "MUV": "car",
    "Van": "car",
    "Bus": "bus",
    "Mini-bus": "bus",
    "Tempo-traveller": "bus",
    "Truck": "truck",
    "LCV": "truck",
    "Three-wheeler": "three-wheeler",
}
COCO_NAMES = {
    "motorcycle": "two-wheeler",
    "motorbike": "two-wheeler",
    "bicycle": "bicycle",
    "car": "car",
    "bus": "bus",
    "truck": "truck",
}
MEAN = np.array([0.485, 0.456, 0.406], np.float32)
STD = np.array([0.229, 0.224, 0.225], np.float32)


def load_truth(path: Path, limit: int, exclude: Path | None = None) -> COCO:
    raw = json.loads(path.read_text())
    seen = {i["file_name"] for i in json.loads(exclude.read_text())["images"]} if exclude else ()
    images = [i for i in raw["images"] if i["file_name"] not in seen]
    images = images[:limit] if limit else images
    ids = {i["id"] for i in images}
    group = {c["id"]: UVH.get(c["name"]) for c in raw["categories"]}
    anns = [
        {**a, "category_id": GROUPS.index(g) + 1}
        for a in raw["annotations"]
        if a["image_id"] in ids and (g := group[a["category_id"]])
    ]
    other = [a for a in raw["annotations"] if a["image_id"] in ids and not group[a["category_id"]]]
    free = max((a["id"] for a in raw["annotations"]), default=0) + 1
    for n, (a, k) in enumerate((a, k) for a in other for k in range(len(GROUPS))):
        anns.append({**a, "id": free + n, "category_id": k + 1, "iscrowd": 1})
    gt = COCO()
    gt.dataset = {
        "info": {},
        "images": images,
        "annotations": anns,
        "categories": [{"id": i + 1, "name": g} for i, g in enumerate(GROUPS)],
    }
    with contextlib.redirect_stdout(io.StringIO()):
        gt.createIndex()
    return gt


def merge_riders(two: np.ndarray, people: np.ndarray) -> np.ndarray:
    """Grow each two-wheeler box to cover the people sitting on it."""
    out = two.copy()
    for px1, py1, px2, py2 in people:
        w = np.minimum(two[:, 2], px2) - np.maximum(two[:, 0], px1)
        h = np.minimum(two[:, 3], py2) - np.maximum(two[:, 1], py1)
        inter = np.clip(w, 0, None) * np.clip(h, 0, None)
        frac = inter / max((px2 - px1) * (py2 - py1), 1e-6)
        k = int(frac.argmax())
        # A rider overlaps the seat and sits above the wheels; a passer-by does not.
        if frac[k] > 0.2 and py1 < two[k, 1] + 0.3 * (two[k, 3] - two[k, 1]):
            out[k, :2] = np.minimum(out[k, :2], (px1, py1))
            out[k, 2:] = np.maximum(out[k, 2:], (px2, py2))
    return out


def evaluate(gt: COCO, results: list[dict]) -> COCOeval:
    with contextlib.redirect_stdout(io.StringIO()):
        ev = COCOeval(gt, gt.loadRes(results), "bbox")
        ev.evaluate()
        ev.accumulate()
    return ev


def table(ev: COCOeval, gt: COCO) -> dict:
    """AP50:95, AP50 and the recall reached while nine in ten detections are right."""
    precision = ev.eval["precision"]  # IoU, recall, class, area, max detections
    out = {}
    for k, g in enumerate(GROUPS):
        cell = precision[:, :, k, 0, 2]
        if not (cell > -1).any():
            continue
        good = np.flatnonzero(cell[0] >= 0.9)
        out[g] = {
            "AP": round(float(cell[cell > -1].mean()), 4),
            "AP50": round(float(cell[0][cell[0] > -1].mean()), 4),
            "recall_at_90_precision": round(float(ev.params.recThrs[good[-1]]), 2)
            if len(good)
            else 0.0,
            "boxes": len(gt.getAnnIds(catIds=[k + 1], iscrowd=False)),
        }
    return out


class Detector:
    def __init__(
        self,
        model: str,
        config: str,
        size: int,
        normalize: bool,
        threads: int,
        prob: bool,
        nms: float = 0,
        cuda: bool = False,
    ):
        opt = ort.SessionOptions()
        opt.intra_op_num_threads = threads
        if cuda:
            ort.preload_dlls()  # the CUDA libraries that came with PyTorch
        providers = ["CUDAExecutionProvider"] if cuda else ["CPUExecutionProvider"]
        self.session = ort.InferenceSession(model, opt, providers=providers)
        if cuda and "CUDAExecutionProvider" not in self.session.get_providers():
            raise SystemExit("onnxruntime did not find the GPU")
        names = {int(k): v for k, v in json.loads(Path(config).read_text())["id2label"].items()}
        self.names = names
        self.size, self.normalize, self.prob, self.nms = size, normalize, prob, nms

    def __call__(self, bgr: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        x = cv2.resize(
            cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB),
            (self.size, self.size),
            interpolation=cv2.INTER_LINEAR,
        )
        x = x.astype(np.float32) / 255
        if self.normalize:
            x = (x - MEAN) / STD
        name = self.session.get_inputs()[0].name
        out = self.session.run(None, {name: x.transpose(2, 0, 1)[None]})
        boxes = next(o for o in out if o.shape[-1] == 4)[0]
        logits = next(o for o in out if o.shape[-1] != 4)[0]
        prob = logits if self.prob else 1 / (1 + np.exp(-logits))
        if self.nms:  # anchor-based models return several boxes per vehicle
            corner = np.hstack([boxes[:, :2] - boxes[:, 2:] / 2, boxes[:, 2:]]) * 10000
            keep = np.zeros_like(prob, bool)
            for c in range(prob.shape[1]):
                near = cv2.dnn.NMSBoxes(corner.tolist(), prob[:, c].tolist(), 0.01, self.nms)
                keep[np.asarray(near, int).ravel(), c] = True
            prob = np.where(keep, prob, 0)
        top = np.argsort(-prob, axis=None)[:300]
        q, c = np.unravel_index(top, prob.shape)
        cx, cy, w, h = boxes[q].T
        xyxy = np.stack([cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2], 1)
        return xyxy, prob[q, c], c


def pictures(folder: Path, images: list[dict]) -> Iterator[tuple[dict, np.ndarray]]:
    """Read images ahead of the detector, a few at a time."""
    with ThreadPoolExecutor(4) as pool:
        for i in range(0, len(images), 32):
            part = images[i : i + 32]
            yield from zip(
                part,
                pool.map(lambda x: cv2.imread(str(folder / x["file_name"])), part),
                strict=True,
            )


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--model", required=True)
    p.add_argument("--config", required=True)
    p.add_argument("--size", type=int, required=True)
    p.add_argument("--normalize", action="store_true")
    p.add_argument("--probabilities", action="store_true", help="scores need no sigmoid")
    p.add_argument("--nms", type=float, default=0, help="IoU for models that need it")
    p.add_argument("--labels", type=Path, required=True)
    p.add_argument("--images", type=Path, required=True)
    p.add_argument("--limit", type=int, default=0)
    p.add_argument("--exclude", type=Path, help="label file whose images are left out")
    p.add_argument("--merge-riders", action="store_true")
    p.add_argument("--threads", type=int, default=4)
    p.add_argument("--cuda", action="store_true")
    p.add_argument("--out", type=Path)
    p.add_argument("--save", type=Path, help="keep the detections for compare_detectors.py")
    a = p.parse_args()

    gt = load_truth(a.labels, a.limit, a.exclude)
    det = Detector(
        a.model, a.config, a.size, a.normalize, a.threads, a.probabilities, a.nms, a.cuda
    )
    results, ms = [], []
    for info, img in pictures(a.images, gt.dataset["images"]):
        start = time.perf_counter()
        xyxy, score, cls = det(img)
        ms.append(1e3 * (time.perf_counter() - start))
        names = np.array([det.names.get(int(c), "") for c in cls])
        if a.merge_riders:
            two = np.isin(names, ["motorcycle", "motorbike", "bicycle"])
            people = xyxy[(names == "person") & (score > 0.3)]
            if two.any() and len(people):
                xyxy[two] = merge_riders(xyxy[two], people)
        scale = np.array([info["width"], info["height"]] * 2)
        for b, s, n in zip(xyxy * scale, score, names, strict=True):
            g = n if n in GROUPS else COCO_NAMES.get(n) or UVH.get(n)
            if g:
                results.append(
                    {
                        "image_id": info["id"],
                        "category_id": GROUPS.index(g) + 1,
                        "bbox": [float(b[0]), float(b[1]), float(b[2] - b[0]), float(b[3] - b[1])],
                        "score": float(s),
                    }
                )

    if a.save:
        a.save.parent.mkdir(parents=True, exist_ok=True)
        a.save.write_text(json.dumps(results))
    ev = evaluate(gt, results)
    report = {
        "model": Path(a.model).name,
        "images": len(gt.dataset["images"]),
        "input": a.size,
        "normalize": a.normalize,
        "merge_riders": a.merge_riders,
        "median_ms": round(float(np.median(ms)), 1),
        "groups": table(ev, gt),
    }
    print(json.dumps(report, indent=1))
    if a.out:
        a.out.parent.mkdir(parents=True, exist_ok=True)
        a.out.write_text(json.dumps(report, indent=1) + "\n")


if __name__ == "__main__":
    main()
