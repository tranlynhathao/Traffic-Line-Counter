"""Prepare UVH-26 and fine-tune detectors on Modal; data and results stay on a volume.

    modal run jobs/modal_train.py --prep "--split train --limit 3000" \
        --train "--checkpoint ustc-community/dfine-nano-coco --epochs 1 --limit 2400 --dev 200 --out check-n"
    modal volume get t7-vol out/check-n runs/check-n

``--train`` holds jobs separated by ";". Each job is one GPU container that stops when
training ends. A job started again with the same ``--out`` resumes from its last epoch.
Add ``--detach`` after ``modal run`` to keep everything running when this machine goes away.
"""

from __future__ import annotations

import shlex
from pathlib import Path

import modal

ROOT = Path(__file__).resolve().parent.parent
GPU = "L4"

image = (
    modal.Image.debian_slim(python_version="3.12")
    .uv_pip_install(
        "torch==2.16.0",
        "torchvision",
        "transformers==5.27.1",
        "opencv-python-headless",
        "onnxruntime",
        "pycocotools",
        "certifi",
        "pillow",
        "scipy",
    )
    .env({"HF_HOME": "/vol/hf", "PYTHONUNBUFFERED": "1", "PYTHONPATH": "/app/scripts"})
    .add_local_dir(ROOT / "scripts", "/app/scripts", ignore=["__pycache__"])
)
vol = modal.Volume.from_name("t7-vol", create_if_missing=True)
app = modal.App("t7-dt", image=image)


@app.function(cpu=4, memory=6144, volumes={"/vol": vol}, timeout=3 * 3600)
def prep(args: str) -> str:
    """Download and shrink images, then store them as one tar: many small files read slowly."""
    import subprocess
    import sys
    import time

    began = time.time()
    argv = shlex.split(args)
    split = argv[argv.index("--split") + 1]
    limit = argv[argv.index("--limit") + 1] if "--limit" in argv else "all"
    cmd = [sys.executable, "/app/scripts/fetch_uvh26.py", "--root", "/tmp/d", "--workers", "16"]
    # Files that are already there are skipped, so a second pass only fetches failures.
    if subprocess.run([*cmd, *argv], check=False).returncode:
        subprocess.run([*cmd, *argv], check=True)
    tar = f"/vol/data/{split}-{limit}.tar"
    Path("/vol/data").mkdir(exist_ok=True)
    subprocess.run(["tar", "cf", tar, "-C", "/tmp/d", "."], check=True)
    vol.commit()
    return f"{tar} {Path(tar).stat().st_size / 1e9:.2f} GB in {time.time() - began:.0f}s"


@app.function(gpu=GPU, cpu=8, memory=24576, volumes={"/vol": vol}, timeout=6 * 3600)
def train(args: str, data: str) -> str:
    import subprocess
    import sys
    import threading
    import time

    began = time.time()
    Path("/tmp/d").mkdir(exist_ok=True)
    subprocess.run(["tar", "xf", f"/vol/data/{data}.tar", "-C", "/tmp/d"], check=True)
    unpack = time.time() - began
    argv = shlex.split(args)
    i = argv.index("--out")
    argv[i + 1] = f"/vol/out/{argv[i + 1]}"
    done = threading.Event()

    def keep() -> None:
        while not done.wait(120):
            vol.commit()

    threading.Thread(target=keep, daemon=True).start()
    r = subprocess.run(
        [sys.executable, "/app/scripts/train.py", "--root", "/tmp/d", "--workers", "16", *argv],
        check=False,
    )
    done.set()
    vol.commit()
    smi = ["nvidia-smi", "--query-gpu=name,memory.total", "--format=csv,noheader"]
    gpu = subprocess.run(smi, check=False, capture_output=True, text=True).stdout.strip()
    took = time.time() - began
    return f"exit {r.returncode} after {took:.0f}s ({unpack:.0f}s unpacking) on {gpu}"


@app.function(cpu=0.125, memory=256, volumes={"/vol": vol}, timeout=10 * 3600)
def pipeline(prep_args: str, train_args: str, data: str) -> list[str]:
    """Run preparation, then every training job, without needing the local machine."""
    vol.reload()
    notes = []
    if prep_args and not Path(f"/vol/data/{data}.tar").exists():
        notes.append(f"prep -> {prep.remote(prep_args)}")
    jobs = [j.strip() for j in train_args.split(";") if j.strip()]
    calls = [(j, train.spawn(j, data)) for j in jobs]
    notes += [f"{job} -> {call.get()}" for job, call in calls]
    print("\n".join(notes))
    return notes


@app.local_entrypoint()
def main(prep: str = "", train: str = "", data: str = "train-all"):
    print("\n".join(pipeline.remote(prep, train, data)))
