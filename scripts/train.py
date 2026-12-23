"""Fine-tune a D-FINE checkpoint on the UVH-26 road-user groups.

Model selection uses images held out of the training split. The UVH-26 validation
split is never read here, so it stays a clean test set.

    python scripts/train.py --root /data/uvh26 --checkpoint ustc-community/dfine-small-coco \
        --epochs 8 --batch 16 --out runs/small
"""

from __future__ import annotations

import argparse
import contextlib
import copy
import io
import json
import math
import random
import time
from pathlib import Path

import numpy as np
import torch
from eval_detector import GROUPS, UVH
from pycocotools.coco import COCO
from pycocotools.cocoeval import COCOeval
from torch.utils.data import DataLoader, Dataset
from torchvision import tv_tensors
from torchvision.io import ImageReadMode, decode_image
from torchvision.transforms import v2
from transformers import DFineForObjectDetection


class Boxes(Dataset):
    def __init__(self, raw: dict, images: list[dict], folder: Path, size: int, train: bool):
        group = {c["id"]: UVH.get(c["name"]) for c in raw["categories"]}
        self.items = {i["id"]: (i, [], []) for i in images}
        for a in raw["annotations"]:
            g = group[a["category_id"]]
            if g and a["image_id"] in self.items:
                x, y, w, h = a["bbox"]
                self.items[a["image_id"]][1].append([x, y, x + w, y + h])
                self.items[a["image_id"]][2].append(GROUPS.index(g))
        self.ids = list(self.items)
        self.folder = folder
        steps = []
        if train:
            steps = [
                v2.RandomPhotometricDistort(p=0.5),
                v2.RandomZoomOut(fill=0, side_range=(1.0, 2.0), p=0.3),
                v2.RandomIoUCrop(min_scale=0.4),
                v2.RandomHorizontalFlip(),
                v2.ClampBoundingBoxes(),
                v2.SanitizeBoundingBoxes(min_size=2),
            ]
        steps += [v2.Resize((size, size), antialias=True), v2.ToDtype(torch.float32, scale=True)]
        self.tf = v2.Compose(steps)

    def __len__(self) -> int:
        return len(self.ids)

    def __getitem__(self, n: int) -> tuple[torch.Tensor, dict]:
        info, boxes, labels = self.items[self.ids[n]]
        path = self.folder / f"{Path(info['file_name']).stem}.jpg"
        img = tv_tensors.Image(decode_image(str(path), ImageReadMode.RGB))
        h, w = img.shape[-2:]
        # Labels are in original pixels, the stored copy is smaller.
        scale = torch.tensor([w / info["width"], h / info["height"]] * 2)
        xyxy = torch.tensor(boxes, dtype=torch.float32).reshape(-1, 4) * scale
        sample = {
            "boxes": tv_tensors.BoundingBoxes(xyxy, format="XYXY", canvas_size=(h, w)),
            "labels": torch.tensor(labels, dtype=torch.long),
        }
        img, sample = self.tf(img, sample)
        side = img.shape[-1]
        x1, y1, x2, y2 = (sample["boxes"].as_subclass(torch.Tensor) / side).unbind(-1)
        cxcywh = torch.stack([(x1 + x2) / 2, (y1 + y2) / 2, x2 - x1, y2 - y1], -1)
        return img.as_subclass(torch.Tensor), {
            "class_labels": sample["labels"],
            "boxes": cxcywh,
            "image_id": info["id"],
        }


def collate(batch: list) -> tuple[torch.Tensor, list[dict]]:
    return torch.stack([b[0] for b in batch]), [b[1] for b in batch]


@torch.no_grad()
def score(model, data: Boxes, loader: DataLoader, device: str) -> dict:
    model.eval()
    results = []
    for x, target in loader:
        out = model(x.to(device))
        prob = out.logits.float().sigmoid().cpu()
        boxes = out.pred_boxes.float().cpu()
        for p, b, t in zip(prob, boxes, target, strict=True):
            info = data.items[t["image_id"]][0]
            s, k = p.flatten().topk(300)
            q, c = k // p.shape[1], k % p.shape[1]
            cx, cy, w, h = (b[q] * torch.tensor([info["width"], info["height"]] * 2)).unbind(-1)
            xywh = torch.stack([cx - w / 2, cy - h / 2, w, h], -1).tolist()
            results += [
                {"image_id": info["id"], "category_id": g + 1, "bbox": r, "score": v}
                for r, v, g in zip(xywh, s.tolist(), c.tolist(), strict=True)
            ]
    gt = COCO()
    anns = []
    for info, boxes, labels in data.items.values():
        for (x1, y1, x2, y2), g in zip(boxes, labels, strict=True):
            w, h = x2 - x1, y2 - y1
            anns.append(
                {
                    "id": len(anns) + 1,
                    "image_id": info["id"],
                    "category_id": g + 1,
                    "bbox": [x1, y1, w, h],
                    "area": w * h,
                    "iscrowd": 0,
                }
            )
    gt.dataset = {
        "info": {},
        "images": [i for i, _, _ in data.items.values()],
        "annotations": anns,
        "categories": [{"id": i + 1, "name": g} for i, g in enumerate(GROUPS)],
    }
    with contextlib.redirect_stdout(io.StringIO()):
        gt.createIndex()
        ev = COCOeval(gt, gt.loadRes(results), "bbox")
        ev.evaluate()
        ev.accumulate()
        ev.summarize()
    p = ev.eval["precision"][:, :, :, 0, 2]
    per = {
        g: round(float(p[:, :, k][p[:, :, k] > -1].mean()), 4)
        for k, g in enumerate(GROUPS)
        if (p[:, :, k] > -1).any()
    }
    return {"mAP": round(float(ev.stats[0]), 4), "mAP50": round(float(ev.stats[1]), 4), **per}


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--root", type=Path, required=True)
    p.add_argument("--checkpoint", required=True)
    p.add_argument("--out", type=Path, required=True)
    p.add_argument("--epochs", type=int, default=12)
    p.add_argument("--batch", type=int, default=32)
    p.add_argument("--size", type=int, default=640)
    p.add_argument("--lr", type=float, default=4e-4)
    p.add_argument("--backbone-lr", type=float, default=2e-4)
    p.add_argument("--dev", type=int, default=1000, help="training images kept for selection")
    p.add_argument("--limit", type=int, default=0, help="use only this many images, for a check")
    p.add_argument("--labels", default="train.json")
    p.add_argument("--workers", type=int, default=8)
    p.add_argument("--timing", action="store_true", help="print where each step spends its time")
    p.add_argument("--seed", type=int, default=0)
    p.add_argument("--device", default="cuda" if torch.cuda.is_available() else "cpu")
    a = p.parse_args()

    random.seed(a.seed)
    np.random.seed(a.seed)
    torch.manual_seed(a.seed)
    a.out.mkdir(parents=True, exist_ok=True)

    raw = json.loads((a.root / a.labels).read_text())
    folder = a.root / "train" if a.labels.startswith("train") else a.root / "val"
    images = sorted(raw["images"], key=lambda i: i["id"])
    images = [i for i in images if (folder / f"{Path(i['file_name']).stem}.jpg").exists()]
    random.Random(a.seed).shuffle(images)
    images = images[: a.limit] if a.limit else images
    dev = Boxes(raw, images[: a.dev], folder, a.size, train=False)
    train = Boxes(raw, images[a.dev :], folder, a.size, train=True)
    kw = {"num_workers": a.workers, "collate_fn": collate, "persistent_workers": a.workers > 0}
    train_dl = DataLoader(
        train, a.batch, shuffle=True, drop_last=True, pin_memory=a.device == "cuda", **kw
    )
    dev_dl = DataLoader(dev, a.batch, **kw)
    print(f"{len(train)} training images, {len(dev)} for selection", flush=True)

    model = DFineForObjectDetection.from_pretrained(
        a.checkpoint,
        id2label=dict(enumerate(GROUPS)),
        label2id={g: i for i, g in enumerate(GROUPS)},
        ignore_mismatched_sizes=True,
    ).to(a.device)
    ema = copy.deepcopy(model).eval().requires_grad_(False)
    back = [w for n, w in model.named_parameters() if "backbone" in n and w.requires_grad]
    rest = [w for n, w in model.named_parameters() if "backbone" not in n and w.requires_grad]
    opt = torch.optim.AdamW(
        [{"params": back, "lr": a.backbone_lr}, {"params": rest, "lr": a.lr}], weight_decay=1e-4
    )
    total = a.epochs * len(train_dl)
    warm = min(500, max(total // 10, 1))

    def factor(i: int) -> float:
        if i < warm:
            return (i + 1) / warm
        return 0.02 + 0.98 * 0.5 * (1 + math.cos(math.pi * (i - warm) / max(total - warm, 1)))

    sched = torch.optim.lr_scheduler.LambdaLR(opt, factor)
    state, start, best, log = a.out / "last.pt", 0, -1.0, []
    if state.exists():
        s = torch.load(state, map_location=a.device, weights_only=True)
        model.load_state_dict(s["model"])
        ema.load_state_dict(s["ema"])
        opt.load_state_dict(s["opt"])
        sched.load_state_dict(s["sched"])
        start, best, log = s["epoch"], s["best"], s["log"]
        print(f"resumed after epoch {start}", flush=True)

    # Pairs of averaged and live tensors, updated in one call per step.
    live = list(model.state_dict().values())
    kept = list(ema.state_dict().values())
    floats = [i for i, w in enumerate(kept) if w.is_floating_point()]
    others = [i for i, w in enumerate(kept) if not w.is_floating_point()]
    clock = dict.fromkeys(["data", "forward", "backward", "update"], 0.0)

    def tick(name: str, since: float) -> float:
        if a.timing:
            if a.device == "cuda":
                torch.cuda.synchronize()
            clock[name] += time.time() - since
        return time.time()

    step = start * len(train_dl)
    amp = torch.autocast("cuda", torch.bfloat16) if a.device == "cuda" else contextlib.nullcontext()
    for epoch in range(start, a.epochs):
        model.train()
        began, seen, running = time.time(), 0, 0.0
        mark = time.time()
        for x, target in train_dl:
            mark = tick("data", mark)
            target = [{k: t[k].to(a.device) for k in ("class_labels", "boxes")} for t in target]
            with amp:
                loss = model(x.to(a.device, non_blocking=True), labels=target).loss
            if not torch.isfinite(loss):
                raise SystemExit(f"loss is {loss.item()} at step {step}")
            mark = tick("forward", mark)
            opt.zero_grad(set_to_none=True)
            loss.backward()
            mark = tick("backward", mark)
            torch.nn.utils.clip_grad_norm_(model.parameters(), 0.1)
            opt.step()
            sched.step()
            step += 1
            decay = 0.9999 * (1 - math.exp(-step / 1000))
            with torch.no_grad():
                torch._foreach_lerp_(
                    [kept[i] for i in floats], [live[i] for i in floats], 1 - decay
                )
                for i in others:
                    kept[i].copy_(live[i])
            mark = tick("update", mark)
            seen += len(x)
            running += loss.item() * len(x)
            if step % 100 == 0:
                rate = seen / (time.time() - began)
                print(f"epoch {epoch + 1} step {step}/{total} {rate:.0f} img/s", flush=True)
            if a.timing and step % 25 == 0:
                print("s/step", {k: round(v / 25, 3) for k, v in clock.items()}, flush=True)
                clock.update(dict.fromkeys(clock, 0.0))
        row = {
            "epoch": epoch + 1,
            "loss": round(running / max(seen, 1), 3),
            "train_s": round(time.time() - began),
            **score(ema, dev, dev_dl, a.device),
        }
        log.append(row)
        print(json.dumps(row), flush=True)
        if row["mAP"] > best:
            best = row["mAP"]
            ema.save_pretrained(a.out / "best")
        torch.save(
            {
                "model": model.state_dict(),
                "ema": ema.state_dict(),
                "opt": opt.state_dict(),
                "sched": sched.state_dict(),
                "epoch": epoch + 1,
                "best": best,
                "log": log,
            },
            state,
        )
        (a.out / "log.json").write_text(
            json.dumps({"args": vars(a), "log": log}, default=str, indent=1)
        )


if __name__ == "__main__":
    main()
