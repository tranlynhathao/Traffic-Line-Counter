"""Store the weights of an ONNX file as 16-bit floats, to halve the download.

Each large tensor gets a Cast back to 32 bits, which the runtime folds when it loads the
model. The arithmetic stays in 32 bits, so the file runs wherever the original did.

    python scripts/half_weights.py model.onnx model.half.onnx
"""

from __future__ import annotations

import argparse
from pathlib import Path

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper


def halve(model: onnx.ModelProto, smallest: int = 256) -> int:
    """Convert weights in place and return how many tensors changed."""
    graph = model.graph
    casts = []
    for tensor in graph.initializer:
        if tensor.data_type != TensorProto.FLOAT:
            continue
        full = numpy_helper.to_array(tensor)
        with np.errstate(over="ignore"):
            half = full.astype(np.float16)
        if full.size < smallest or not np.isfinite(half).all():
            continue  # small tensors save nothing; 16 bits cannot hold values above 65504
        name = tensor.name
        tensor.CopyFrom(numpy_helper.from_array(half, f"{name}__half"))
        casts.append(helper.make_node("Cast", [f"{name}__half"], [name], to=TensorProto.FLOAT))
    nodes = [*casts, *graph.node]
    del graph.node[:]
    graph.node.extend(nodes)
    return len(casts)


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("source", type=Path)
    p.add_argument("target", type=Path)
    a = p.parse_args()
    model = onnx.load(a.source)
    changed = halve(model)
    onnx.checker.check_model(model)
    onnx.save(model, a.target)
    before, after = (f.stat().st_size / 1e6 for f in (a.source, a.target))
    print(f"{changed} tensors halved, {before:.1f} MB to {after:.1f} MB")


if __name__ == "__main__":
    main()
