// The page in a browser with a drawn video and a scripted detector: node tests/page.mjs
// (needs Playwright; PLAYWRIGHT may name its folder)
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { extname, join } from "node:path";

const root = new URL("../web/", import.meta.url).pathname;
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT ?? join(execSync("npm root -g").toString().trim(), "playwright"));
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".jpg": "image/jpeg" };
const film = await readFile(new URL("fixtures/road.webm", import.meta.url));
// one car drives left, as in the drawn video: its left edge is at 560 - 300 t
const worker = `onmessage = ({ data }) => {
  if (data.type === "load") return postMessage({ type: "ready", provider: "wasm" });
  data.bitmap.close();
  const box = [640 - 300 * data.t, 575, 160, 120];
  postMessage({ type: "boxes", dets: box[0] > 0 ? [{ box, score: 0.9, label: "car" }] : [], t: data.t, epoch: data.epoch, ms: 1 });
};`;
const server = createServer(async (req, res) => {
  const path = new URL(req.url, "http://x").pathname.replace(/\/$/, "/index.html");
  if (path.endsWith(".mp4")) {
    const [from, to] = (/bytes=(\d+)-(\d*)/.exec(req.headers.range ?? "")?.slice(1) ?? [0, ""]).map((v) => (v === "" ? film.length - 1 : Number(v)));
    const headers = { "content-type": "video/webm", "accept-ranges": "bytes", "content-length": to - from + 1, "content-range": `bytes ${from}-${to}/${film.length}` };
    return res.writeHead(req.headers.range ? 206 : 200, headers).end(film.subarray(from, to + 1));
  }
  const body = path === "/lib/worker.js" ? worker : await readFile(join(root, path)).catch(() => null);
  res.writeHead(body ? 200 : 404, { "content-type": types[extname(path)] ?? "application/octet-stream" }).end(body);
}).listen(0);
await new Promise((ok) => server.once("listening", ok));
const home = `http://localhost:${server.address().port}/`;
const browser = await chromium.launch();

async function open(options = {}) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, ...options });
  const page = await context.newPage(), errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(home);
  await page.waitForFunction(() => document.querySelector("#video").readyState >= 2 && document.querySelector("#notice").hidden);
  return { page, errors, close: () => context.close() };
}
const cars = (page) => page.locator("#lanes .lane").nth(2).locator(".vehicle");
const ended = (page) => page.waitForFunction(() => document.querySelector("#video").ended && document.querySelector("#check").textContent);

const tests = {
  async "the first clip starts by itself and the car that crosses pulls into its lane"() {
    const { page, errors, close } = await open();
    await ended(page);
    assert.equal(await cars(page).count(), 1);
    assert.match(await cars(page).getAttribute("aria-label"), /^Car, line A, second 1\.\d, going to the left/);
    assert.equal(await page.locator("#tally table").first().locator("tbody tr").first().innerText().then((t) => t.replace(/\s+/g, " ").trim()), "to the left 0 1 0 0");
    assert.equal(await page.locator("#lanes b").evaluateAll((all) => all.map((b) => b.textContent).join("")), "001000");
    const teal = await cars(page).locator("canvas").evaluate((c) => [...c.getContext("2d").getImageData(c.width / 2, c.height / 2, 1, 1).data]);
    assert.ok(teal[1] - teal[0] > 80, `the picture shows the car, not the road: ${teal}`);
    assert.deepEqual(errors, []);
    await close();
  },
  async "a click on a vehicle goes back to its moment and keeps the count, playing on counts anew"() {
    const { page, errors, close } = await open();
    await ended(page);
    await cars(page).click();
    await page.waitForFunction(() => !document.querySelector("#video").seeking && document.querySelector("#video").currentTime < 2);
    assert.ok(await page.$eval("#video", (v) => v.paused));
    assert.equal(await cars(page).count(), 1);
    await page.click("#play");
    await ended(page);
    assert.equal(await cars(page).count(), 1);
    assert.deepEqual(errors, []);
    await close();
  },
  async "with less motion the page waits for the visitor"() {
    const { page, errors, close } = await open({ reducedMotion: "reduce" });
    await page.waitForTimeout(400);
    assert.ok(await page.$eval("#video", (v) => v.paused && v.currentTime === 0));
    await page.click("#play");
    await cars(page).waitFor();
    assert.deepEqual(errors, []);
    await close();
  },
  async "a moved line starts a new count"() {
    const { page, errors, close } = await open();
    await ended(page);
    await page.locator(".grip").first().focus();
    await page.keyboard.press("ArrowLeft");
    assert.equal(await cars(page).count(), 0);
    assert.equal(await page.locator("#check").textContent(), "");
    assert.deepEqual(errors, []);
    await close();
  },
  async "nothing is wider than a phone"() {
    const { page, errors, close } = await open({ viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true });
    assert.equal(await page.evaluate(() => Math.max(document.documentElement.scrollWidth, ...[...document.querySelectorAll("main > *")].map((el) => el.scrollWidth))), 360);
    assert.equal(await page.locator("#tally table").count(), 2, "both lines have their sign before anything is counted");
    assert.deepEqual(errors, []);
    await close();
  },
};
let failed = 0;
await Promise.all(Object.entries(tests).map(async ([name, run]) => {
  try {
    await run();
    console.log(`ok   ${name}`);
  } catch (e) {
    failed += 1;
    console.log(`FAIL ${name}\n${e.message}`);
  }
}));
await browser.close();
server.close();
process.exit(failed ? 1 : 0);
