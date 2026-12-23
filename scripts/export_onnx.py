"""Export a D-FINE checkpoint to ONNX and refuse the file if it drifts from PyTorch.

A published ONNX file can load, run and still return wrong scores, so the export is
compared with the PyTorch model on real images before it is accepted.

    python scripts/export_onnx.py --checkpoint models/dfine_n_hf --out dfine_n.onnx \
        --check-images uvh26/val --samples 8
"""

from __future__ import annotations

import argparse
from pathlib import Path

import cv2
import numpy as np
import onnx
import onnxruntime as ort
import torch
from transformers import DFineForObjectDetection


def fold_constants(path: Path) -> int:
    """Precompute constant branches; browsers have no float64 kernels for them.

    Returns the number of float64 tensors that are left.
    """
    opt = ort.SessionOptions()
    opt.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_BASIC
    opt.optimized_model_filepath = str(path)
    ort.InferenceSession(path.read_bytes(), opt, providers=["CPUExecutionProvider"])
    graph = onnx.load(path).graph
    double = onnx.TensorProto.DOUBLE
    casts = sum(
        any(a.name == "to" and a.i == double for a in n.attribute)
        for n in graph.node
        if n.op_type == "Cast"
    )
    return casts + sum(t.data_type == double for t in graph.initializer)


class Wrapper(torch.nn.Module):
    """Expose only the two tensors a client needs."""

    def __init__(self, model: DFineForObjectDetection):
        super().__init__()
        self.model = model

    def forward(self, pixel_values: torch.Tensor) -> tuple[torch.Tensor, torch.Tensor]:
        out = self.model(pixel_values)
        return out.logits, out.pred_boxes


def load(path: Path, size: int) -> np.ndarray:
    img = cv2.cvtColor(cv2.imread(str(path)), cv2.COLOR_BGR2RGB)
    img = cv2.resize(img, (size, size), interpolation=cv2.INTER_LINEAR)
    return (img.astype(np.float32) / 255).transpose(2, 0, 1)[None]


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--checkpoint", required=True)
    p.add_argument("--out", type=Path, required=True)
    p.add_argument("--size", type=int, default=640)
    p.add_argument("--opset", type=int, default=17)
    p.add_argument("--check-images", type=Path, required=True)
    p.add_argument("--samples", type=int, default=8)
    p.add_argument("--score-tolerance", type=float, default=0.01)
    p.add_argument("--box-tolerance", type=float, default=0.005)
    a = p.parse_args()

    net = Wrapper(DFineForObjectDetection.from_pretrained(a.checkpoint)).eval()
    images = [load(f, a.size) for f in sorted(a.check_images.glob("*.jpg"))[: a.samples]]
    if not images:
        raise SystemExit(f"no .jpg images in {a.check_images}")

    a.out.parent.mkdir(parents=True, exist_ok=True)
    torch.onnx.export(
        net,
        (torch.from_numpy(images[0]),),
        str(a.out),
        input_names=["pixel_values"],
        output_names=["logits", "pred_boxes"],
        opset_version=a.opset,
        # The newer exporter has no translation for a finite check inside D-FINE.
        dynamo=False,
    )
    if left := fold_constants(a.out):
        print(f"warning: {left} float64 tensors left, WebGPU and WASM may refuse the file")

    session = ort.InferenceSession(str(a.out), providers=["CPUExecutionProvider"])
    worst_score = worst_box = 0.0
    kept = 0
    for x in images:
        with torch.no_grad():
            logits, boxes = net(torch.from_numpy(x))
        score = logits.sigmoid().numpy()[0]
        o_logits, o_boxes = session.run(None, {"pixel_values": x})
        o_score = 1 / (1 + np.exp(-o_logits[0]))
        # Query order can swap between near ties, so compare confident boxes by position.
        for q in np.flatnonzero(score.max(1) > 0.4):
            kept += 1
            gap = np.abs(o_boxes[0] - boxes[0, q].numpy()).max(1)
            gap[o_score.argmax(1) != score[q].argmax()] = np.inf
            k = int(gap.argmin())
            worst_box = max(worst_box, float(gap[k]))
            worst_score = max(worst_score, abs(float(o_score[k].max() - score[q].max())))
    print(
        f"{a.out.name}: {a.out.stat().st_size / 1e6:.1f} MB, {kept} confident boxes on "
        f"{len(images)} images, worst score gap {worst_score:.4f}, worst box gap {worst_box:.4f}"
    )
    if not kept or worst_score > a.score_tolerance or worst_box > a.box_tolerance:
        a.out.rename(a.out.with_suffix(".rejected.onnx"))
        print("export does not match PyTorch, file renamed to .rejected.onnx")
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
