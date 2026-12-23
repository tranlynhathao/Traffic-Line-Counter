import assert from "node:assert/strict";
import { test } from "node:test";
import { keep } from "../web/lib/shelf.js";

/** The few methods of the browser's Cache that are used. */
class FakeCache {
  store = new Map();
  match = async (url) => this.store.get(url);
  put = async (url, response) => void this.store.set(url, response);
  delete = async ({ url }) => this.store.delete(url);
  keys = async () => [...this.store.keys()].map((url) => ({ url }));
}
const at = (name, mark) => `https://example.org/models/${name}.onnx?v=${mark}`;

test("a model is downloaded once", async () => {
  const cache = new FakeCache();
  let downloads = 0;
  const get = async () => (downloads++, new Blob(["weights"]));
  await keep(cache, at("n", "1"), get);
  cache.store.set(at("n", "1"), new Response("weights")); // a real cache can be read again
  assert.equal(await (await keep(cache, at("n", "1"), get)).text(), "weights");
  assert.equal(downloads, 1);
});

test("a retrained model replaces the stored one and leaves other models alone", async () => {
  const cache = new FakeCache();
  await keep(cache, at("n", "1"), async () => new Blob(["old"]));
  await keep(cache, at("s", "1"), async () => new Blob(["other"]));
  const got = await keep(cache, at("n", "2"), async () => new Blob(["new"]));
  assert.equal(await got.text(), "new");
  assert.deepEqual([...cache.store.keys()].sort(), [at("n", "2"), at("s", "1")]);
});

test("a browser without storage still gets the model", async () => {
  const get = async () => new Blob(["weights"]);
  assert.equal(await (await keep(null, at("n", "1"), get)).text(), "weights");
  const full = new FakeCache();
  full.put = async () => {
    throw new Error("quota");
  };
  assert.equal(await (await keep(full, at("n", "1"), get)).text(), "weights");
});
