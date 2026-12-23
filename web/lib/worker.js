// Runs the detector off the main thread, so the video and the page stay smooth.

import * as ort from "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/ort.webgpu.min.mjs";
import { pick } from "./boxes.js";
import { keep } from "./shelf.js";

ort.env.wasm.wasmPaths = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/";
ort.env.logLevel = "error";

const SIZE = 640;
const canvas = new OffscreenCanvas(SIZE, SIZE);
const ctx = canvas.getContext("2d", { willReadFrequently: true });
const pixels = new Float32Array(3 * SIZE * SIZE);
let session = null;

/** Download with progress. */
async function download(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${response.status} ${url}`);
  const total = Number(response.headers.get("content-length")) || 0;
  const chunks = [];
  let loaded = 0;
  for (const reader = response.body.getReader(); ; ) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.length;
    postMessage({ type: "progress", loaded, total });
  }
  return new Blob(chunks);
}

async function load({ url, device }) {
  await session?.release();
  session = null;
  const cache = await caches.open("detectors").catch(() => null);
  const model = await (await keep(cache, url, download)).arrayBuffer();
  postMessage({ type: "compiling" });
  const order = device === "wasm" ? ["wasm"] : ["webgpu", "wasm"];
  for (const provider of order) {
    if (provider === "webgpu" && !(await navigator.gpu?.requestAdapter())) continue;
    try {
      session = await ort.InferenceSession.create(model, { executionProviders: [provider], logSeverityLevel: 3 });
      await run(new Float32Array(3 * SIZE * SIZE)); // the first run compiles the shaders
      return postMessage({ type: "ready", provider });
    } catch (error) {
      if (provider === order.at(-1)) throw error;
    }
  }
}

function run(data) {
  return session.run({ pixel_values: new ort.Tensor("float32", data, [1, 3, SIZE, SIZE]) });
}

async function detect({ bitmap, t, width, height, epoch }) {
  const began = performance.now();
  ctx.drawImage(bitmap, 0, 0, SIZE, SIZE);
  bitmap.close();
  const { data } = ctx.getImageData(0, 0, SIZE, SIZE);
  const plane = SIZE * SIZE;
  for (let i = 0; i < plane; i++) {
    pixels[i] = data[i * 4] / 255;
    pixels[i + plane] = data[i * 4 + 1] / 255;
    pixels[i + 2 * plane] = data[i * 4 + 2] / 255;
  }
  const out = await run(pixels);
  const dets = pick(out.logits.data, out.pred_boxes.data, width, height);
  postMessage({ type: "boxes", dets, t, epoch, ms: performance.now() - began });
}

onmessage = async ({ data }) => {
  try {
    if (data.type === "load") await load(data);
    if (data.type === "frame") await detect(data);
  } catch (error) {
    postMessage({ type: "error", message: String(error?.message ?? error) });
  }
};
