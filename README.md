# Traffic Line Counter

Count motorbikes, cars, buses and trucks as they cross a line you draw on a video. Detection, tracking and counting all run in the browser, so the video never leaves the machine.

**Live demo:** https://tranlynhathao.github.io/Traffic-Line-Counter/

<p align="center"><img src="docs/img/demo.jpg" width="830" alt="The counter on a roundabout clip. Sample videos on the left. In the middle the video with two white lines, A and B, and under it a strip for each line that shows every vehicle as it crossed, numbered along the seconds. On the right the counts by line, direction and kind of vehicle, the comparison with a reference count, and the list of counted vehicles with a picture of each."></p>

Every counted vehicle is listed with its picture, so a count can be checked by looking at it; a click goes back to its moment, and a click on a number in the table lists the vehicles behind it. A strip under the video adds one slice of road per frame along time, which also shows the vehicles the count missed. On the sample clips, vehicles that were missed or counted without a match are marked in red. The list can be saved as CSV.

On three street clips that played no part in the setup, the page's detector and tracker match 42 of 50 crossings, miss 8 and add 8 that have no match. Twelve of those 16 errors come from one busy crossing where vehicles hide each other.

<p align="center"><img src="docs/diagrams/overview.svg" width="830" alt="Overview in three lanes. Training: D-FINE detectors are fine-tuned on UVH-26 traffic camera images and exported to ONNX. In the browser: each video frame goes through the detector on WebGPU or WASM, a tracker links the boxes over time, and a counter registers each vehicle that crosses the line and draws it on the time strip. Check: the same tracker and counter run in Node over street clips and are compared with counts made frame by frame."></p>

## Results

### Counting

| Detector | Tuning clips (32 vehicles) | Final clips (50 vehicles) | Right class, final |
| --- | --- | --- | --- |
| **D-FINE Small, fine-tuned (in the page)** | 31 matched, 1 missed, 0 extra | **42 matched, 8 missed, 8 extra** | 39 |
| DAMO-YOLO-T | 30 matched, 2 missed, 0 extra | 38 matched, 12 missed, 7 extra | 35 |
| RT-DETRv2-S | 31 matched, 1 missed, 0 extra | 42 matched, 8 missed, 5 extra | 39 |

The final clips are far harder than the tuning clips, so the tuning numbers must not be read as the expected accuracy. On the busy crossing (clip 13275193) the page counts 28 vehicles where the reference has 24: 20 match, 4 are missed and 8 are extra.

Each crossing is matched one to one, in time, with a crossing in the reference count. A missed vehicle and a false one therefore do not cancel out, as they would in a plain total.

- **Tuning clips:** two clips, 32 vehicles. The tracker and the lines were adjusted on these only.
- **Final clips:** three clips, 50 vehicles. They were scored once, for all detectors together, with everything else fixed.
- **Reference count:** made from slit scans of each line and from video frames 0.25 to 0.5 s apart. It was made in one pass, before any detector ran on the clip, and has not been recounted independently.

### Detection

AP on 4,697 images:

| Detector | Two-wheeler | Bicycle | Car | Bus | Truck | Three-wheeler | File | Time per frame |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **D-FINE Small, fine-tuned (in the page)** | 0.740 | 0.597 | **0.862** | 0.762 | 0.724 | 0.818 | **21 MB** | 103 ms |
| DAMO-YOLO-T | 0.647 | 0.501 | 0.726 | 0.686 | 0.649 | 0.736 | 33 MB | **60 ms** |
| RT-DETRv2-S | **0.774** | **0.647** | 0.843 | **0.783** | **0.740** | **0.844** | 80 MB | 141 ms |

RT-DETRv2-S is the better detector on five of six classes. D-FINE Small is in the page because it is a quarter of the size. Its two-wheeler AP is 0.093 above DAMO-YOLO-T (95% interval 0.091 to 0.096 over images), mostly from tighter boxes: at IoU 0.50 the two are close, 0.928 and 0.920. Time is the median in the browser on an Apple M1 with WebGPU, measured before fine-tuning on the same architecture.

Scores are on UVH-26 validation images that played no part in choosing a model. They may still come from cameras that also appear in the training images: the dataset has about 26,600 images from about 2,800 cameras and does not say which camera took which. Accuracy on a new camera may therefore be lower. Regions labelled "Others" are ignored. AP is averaged over IoU 0.50 to 0.95.

## How it works

- **Detector.** D-FINE Small (10 M parameters), fine-tuned on 20,349 images from Indian traffic cameras. A two-wheeler is one box around the vehicle and its riders. Weights are stored in 16 bits, which halves the download; the arithmetic stays in 32 bits.
- **Tracker.** It follows ByteTrack: confident boxes are matched first, then faint ones. All its limits are in seconds, not frames, because browsers deliver frames at different rates.
- **Counter.** A vehicle counts when the bottom centre of its box crosses the line. The class is a vote over the whole track.
- **Slow machines.** The video plays only as fast as the detector can follow, and stands still while a frame takes too long. If a stretch still goes unexamined, as can happen with a live camera, the page says how many seconds. Without WebGPU it falls back to WASM.

The page and the evaluation import the same tracker and counter files.

## When not to trust a count

- **The camera has to stand still.** Shaking or panning creates crossings that never happened. The sample clips were hand-held and were stabilised first with `scripts/prepare_clips.py`.
- **Vehicles hide each other.** A line where traffic spreads out, seen from above, misses fewer.
- **The check is small.** 82 vehicles in five clips show large errors, not small differences between detectors. Two of the three final clips (13275193 and 13275194) show the same junction, and almost all of the vehicles are motorbikes.
- **One clip was left out.** In a sixth clip, a dense jam, the wheels were too hidden to make a reliable reference count. The results say nothing about traffic that dense.
- **The training images are Indian.** Vehicles that are rare there may be missed or put in the wrong class.

## Run it

The page needs no build step:

```bash
node scripts/serve.mjs 8123        # then open http://127.0.0.1:8123/
node --test "tests/*.test.mjs"
```

Score a detector on the clips:

```bash
python scripts/detect_clip.py --model web/models/s.onnx --classes groups \
    --clip web/clips/39119259.mp4 --out detections/small/39119259.json
node eval/count.mjs detections tuning 10
```

Train and export:

```bash
python scripts/fetch_uvh26.py --root data --split train
python scripts/train.py --root data --out runs/small \
    --checkpoint ustc-community/dfine-small-coco --epochs 8 --batch 16
python scripts/export_onnx.py --checkpoint runs/small/best --out small.onnx --check-images data/val
python scripts/half_weights.py small.onnx web/models/s.onnx
```

## Layout

| Path | What is there |
| --- | --- |
| `web/` | The page: tracker, counter, vehicle list and strip in `web/lib/`, models, sample clips |
| `eval/` | Counting lines, reference counts, the scorer and its results |
| `scripts/` | Data, training, export, detector scores, clip stabilisation |
| `jobs/` | Training on a rented GPU with Modal |
| `docs/diagrams/` | Source of the overview diagram |

## Sources and licences

Code: Apache 2.0.

- **Data:** [UVH-26](https://huggingface.co/datasets/iisc-aim/UVH-26) (CC BY 4.0), resized to 1280 px.
- **Models:** [D-FINE](https://github.com/Peterande/D-FINE) (Apache 2.0), starting from its COCO weights. The comparison uses the DAMO-YOLO-T and RT-DETRv2-S weights published with UVH-26 (Apache 2.0).
- **Clips:** Pexels [39119259](https://www.pexels.com/video/39119259/), [36135626](https://www.pexels.com/video/36135626/), [31934337](https://www.pexels.com/video/31934337/), [13275194](https://www.pexels.com/video/13275194/) and [13275193](https://www.pexels.com/video/13275193/), under the Pexels licence.
- **Typeface:** [Overpass](https://github.com/RedHatOfficial/Overpass) (SIL Open Font License 1.1).
- **Runtime and icons:** [ONNX Runtime Web](https://onnxruntime.ai/) (MIT), [Tabler Icons](https://tabler.io/icons) (MIT).
