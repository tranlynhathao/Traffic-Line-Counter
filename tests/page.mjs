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

async function open(options = {}, kind = "") {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, ...options });
  const page = await context.newPage(), errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  if (kind === "quiet") await page.route("**/lib/worker.js", (route) => route.fulfill({ contentType: "text/javascript", body: worker.replace("box[0] > 0", "false") }));
  await page.goto(home);
  await page.waitForFunction(() => document.querySelector("#video").readyState >= 2 && document.querySelector("#notice").hidden && document.documentElement.dataset.ready);
  return { page, errors, close: () => context.close() };
}
const cars = (page) => page.locator("#list li:not(.missed)");
const cell = (page, row, column) => page.locator("#tally tbody tr").nth(row).locator("td").nth(column);
const ended = (page) => page.waitForFunction(() => document.querySelector("#video").ended && document.querySelector("#check").textContent);

const tests = {
  async "the first clip starts by itself and the car that crosses is counted and listed with its picture"() {
    const { page, errors, close } = await open();
    await ended(page);
    assert.equal(await cars(page).count(), 1);
    assert.match(await cars(page).innerText(), /^A1\s+Car\s+Line A, to the left\s+1\.\d s$/);
    assert.equal(await page.locator("#tally tbody tr").first().innerText().then((t) => t.replace(/\s+/g, " ").trim()), "A to the left 0 1 Car, line A, to the left 0 0 1 All vehicles, line A, to the left");
    const teal = await cars(page).locator("canvas").evaluate((c) => [...c.getContext("2d").getImageData(c.width / 2, c.height / 2, 1, 1).data]);
    assert.ok(teal[1] - teal[0] > 80, `the picture shows the car, not the road: ${teal}`);
    assert.deepEqual(errors, []);
    await close();
  },
  async "at the end the count is held against the reference count and what was missed is listed"() {
    const { page, errors, close } = await open();
    await ended(page);
    const [, truth, hit, missed, extra] = /of (\d+): (\d+) matched, (\d+) missed, (\d+) extra/.exec(await page.locator("#check").innerText()).map(Number);
    assert.equal(hit + missed, truth);
    assert.equal(hit + extra, 1, "the one counted car either matches or is extra");
    assert.equal(await page.locator("#list .missed").count(), missed);
    const times = await page.locator("#list time").allInnerTexts();
    assert.deepEqual(times.map(parseFloat), times.map(parseFloat).sort((a, b) => b - a), "newest on top");
    assert.deepEqual(errors, []);
    await close();
  },
  async "a number in the table lists its vehicles alone"() {
    const { page, errors, close } = await open();
    await ended(page);
    await cell(page, 0, 1).locator("button").click();
    assert.equal(await page.locator("#log-title").innerText(), "Car, line A, to the left");
    assert.ok((await page.locator("#list li:visible").allInnerTexts()).every((t) => /Car\s+Line A, to the left/.test(t)));
    await page.click("#all");
    assert.equal(await page.locator("#list li:visible").count(), await page.locator("#list li").count());
    assert.equal(await page.locator("#log-title").innerText(), "Vehicles");
    assert.deepEqual(errors, []);
    await close();
  },
  async "a click on a vehicle goes back to its moment and keeps the count, playing on counts anew"() {
    const { page, errors, close } = await open();
    await ended(page);
    await cars(page).locator("button").click();
    await page.waitForFunction(() => !document.querySelector("#video").seeking && document.querySelector("#video").currentTime < 2);
    assert.ok(await page.$eval("#video", (v) => v.paused));
    assert.equal(await cars(page).count(), 1);
    await page.click("#play");
    await ended(page);
    assert.equal(await cars(page).count(), 1);
    assert.deepEqual(errors, []);
    await close();
  },
  async "the saved file holds one row for each counted vehicle"() {
    const { page, errors, close } = await open();
    await ended(page);
    const [file] = await Promise.all([page.waitForEvent("download"), page.click("#save")]);
    const rows = (await readFile(await file.path(), "utf8")).trim().split("\n");
    assert.equal(rows[0], "line,number,seconds,vehicle,direction");
    assert.match(rows[1], /^A,1,1\.\d\d,car,to the left$/);
    assert.equal(rows.length, 2);
    assert.deepEqual(errors, []);
    await close();
  },
  async "with less motion the page waits for the visitor"() {
    const { page, errors, close } = await open({ reducedMotion: "reduce" });
    await page.waitForTimeout(400);
    assert.ok(await page.$eval("#video", (v) => v.paused && v.currentTime === 0));
    assert.match(await page.locator("#empty").innerText(), /listed here/);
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
  async "a video without vehicles gets a plain answer"() {
    const { page, errors, close } = await open({}, "quiet");
    await page.setInputFiles("#file", { name: "road.webm", mimeType: "video/webm", buffer: film });
    await page.waitForFunction(() => document.querySelector("#clips [aria-pressed=true]") === null && document.querySelector("#video").readyState >= 2);
    await page.click("#play");
    await page.waitForFunction(() => /No vehicle was found/.test(document.querySelector("#empty").textContent));
    assert.equal(await page.locator("#list li").count(), 0);
    assert.ok(await page.locator("#save").isDisabled());
    assert.deepEqual(errors, []);
    await close();
  },
  async "the work fits one screen, in few sizes of type"() {
    for (const [width, height] of [[1440, 900], [2560, 1355]]) {
      const { page, errors, close } = await open({ viewport: { width, height } });
      await ended(page);
      const seen = await page.evaluate(() => {
        const parts = ["#clips", "#frame", "#play", "#films", "#tally", "#check", "#list", "#save"];
        const sizes = new Set();
        for (const el of document.querySelectorAll("body *")) if (el.checkVisibility() && [...el.childNodes].some((n) => n.nodeType === 3 && n.data.trim())) sizes.add(parseFloat(getComputedStyle(el).fontSize));
        return {
          scroll: document.documentElement.scrollHeight - innerHeight,
          out: parts.filter((p) => { const r = document.querySelector(p).getBoundingClientRect(); return !r.width || r.bottom > innerHeight + 1 || r.right > innerWidth + 1; }),
          sizes: [...sizes],
          video: document.querySelector("#frame").clientWidth / innerWidth,
        };
      });
      assert.equal(seen.scroll, 0);
      assert.deepEqual(seen.out, []);
      assert.ok(Math.max(...seen.sizes) <= 20 && seen.sizes.length <= 5, String(seen.sizes));
      assert.ok(seen.video > 0.5, `the video is ${seen.video} of the width`);
      assert.deepEqual(errors, []);
      await close();
    }
  },
  async "the measurements have their own view"() {
    const { page, errors, close } = await open();
    await page.click("#tab-accuracy");
    assert.ok(await page.locator("#count").isHidden());
    assert.match(await page.locator(".counting .set").first().innerText(), /42 of 50/);
    assert.equal(await page.locator(".detecting tbody tr").count(), 3);
    await page.click("#tab-count");
    assert.ok(await page.locator("#video").isVisible());
    assert.deepEqual(errors, []);
    await close();
  },
  async "nothing is wider than a phone"() {
    for (const width of [390, 320]) {
      const { page, errors, close } = await open({ viewport: { width, height: 740 }, isMobile: true, hasTouch: true });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      assert.equal(await page.locator("#tally tbody tr").count(), 5, "both lines have their rows before anything is counted");
      await page.click("#tab-accuracy");
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      assert.deepEqual(errors, []);
      await close();
    }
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
