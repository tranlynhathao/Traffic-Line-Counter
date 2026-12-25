// The words the page puts together while it runs.

export const KINDS = {
  "two-wheeler": "Motorbike",
  bicycle: "Bicycle",
  car: "Car",
  bus: "Bus",
  truck: "Truck",
  "three-wheeler": "Three-wheeler",
};

export const WAYS = ["to the right", "downwards", "to the left", "upwards"];

const STRINGS = {
  loading: "Downloading the model, {done} of {all} MB",
  compiling: "Preparing the model",
  failed: "The model could not run: {why}",
  noCamera: "The camera did not open. Check this page's camera permission.",
  noVideo: "This browser cannot read the video. Try an MP4 (H.264) file.",
  speed: "{device}, {ms} ms per frame",
  slowed: "video at {rate}x to keep up",
  unseen: "{s} s not examined, so some may be missing",
  handle: "End of line {name}, move it with the arrow keys",
  film: "Pictures of the road under line {name}, over time. Click to go to that moment.",
  remove: "Remove line {name}",
  at: "second {t}, {n} vehicles counted",
  checked: "Against a reference count of {truth}: {hit} matched, {missed} missed, {extra} extra.",
  checkedPart: "Seconds {from} to {until} against a reference count of {truth}: {hit} matched, {missed} missed, {extra} extra.",
  none: "No vehicle crossed the line in this video.",
  nothing: "No vehicle was found in this video, so there is nothing to count.",
  waiting: "Vehicles are listed here as they cross a line.",
};

export const say = (key, values = {}) => STRINGS[key].replace(/\{(\w+)\}/g, (_, k) => values[k] ?? "");
