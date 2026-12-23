// Keeps downloaded models in the browser, one version of each.

/**
 * The address carries a mark of the file's content (`model.onnx?v=...`), so a retrained
 * model is a new address. The version it replaces is removed: it would never be read again.
 *
 * @param {Cache | null} cache null when the browser refuses storage
 * @param {string} url
 * @param {(url: string) => Promise<Blob>} fetchBlob
 */
export async function keep(cache, url, fetchBlob) {
  const kept = await cache?.match(url);
  if (kept) return kept.blob();
  const blob = await fetchBlob(url);
  try {
    const { origin, pathname } = new URL(url);
    for (const old of (await cache?.keys()) ?? []) {
      const at = new URL(old.url);
      if (at.origin === origin && at.pathname === pathname) await cache.delete(old);
    }
    await cache?.put(url, new Response(blob));
  } catch {
    // Storage may be full or private; the model still works for this visit.
  }
  return blob;
}
