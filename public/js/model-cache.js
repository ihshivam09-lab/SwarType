// Offline Model Cache Manager for SwarType using the browser Cache API.
// Stores gzipped on-device speech model files locally so voice works 100% offline
// after a single download, with live byte-level progress and multi-mirror fallback
// (works on local server, Vercel, and inside a Capacitor Android APK).

export const MODEL_CACHE_NAME = "swartype-models-v1";

const MODEL_MIRRORS = [
  "/tinyasr/models/",
  "https://dkaraush.github.io/tinyasr/models/",
  "https://huggingface.co/TelegramMessenger/TinyASR/resolve/main/models/",
];

export const HELPER_FILES = [
  { file: "silero_vad.onnx", label: "Voice activity detector", mb: 2.0 },
  { file: "tinylid.bin", label: "Auto language detection", mb: 4.0 },
  { file: "tinypar.tpar", label: "Smart paragraphs", mb: 0.7 },
];

export const STARTER_PACK_FILES = [
  "silero_vad.onnx",
  "tinylid.bin",
  "tinypar.tpar",
  "en-ru-uk.tzf",
  "hi-mr-ur.tzf",
];

function cacheKey(file) {
  const clean = file.endsWith(".gz") ? file : `${file}.gz`;
  // Always key by a stable synthetic same-origin URL so Cache API matches across mirrors
  return `${self.location.origin}/__swartype_model_cache__/${clean}`;
}

export function isCacheSupported() {
  return typeof caches !== "undefined";
}

export async function openModelCache() {
  if (!isCacheSupported()) return null;
  try {
    return await caches.open(MODEL_CACHE_NAME);
  } catch {
    return null;
  }
}

export async function isModelCached(file) {
  const cache = await openModelCache();
  if (!cache) return false;
  const hit = await cache.match(cacheKey(file));
  return Boolean(hit);
}

export async function listCachedModels() {
  const cache = await openModelCache();
  if (!cache) return [];
  const keys = await cache.keys();
  return keys
    .map((req) => {
      const name = req.url.split("/").pop() || "";
      return name.replace(/\.gz$/, "");
    })
    .filter(Boolean);
}

export async function getCacheSizeBytes() {
  const cache = await openModelCache();
  if (!cache) return 0;
  let total = 0;
  const keys = await cache.keys();
  for (const req of keys) {
    const res = await cache.match(req);
    if (!res) continue;
    const len = Number(res.headers.get("content-length"));
    if (len > 0) {
      total += len;
    } else {
      try {
        total += (await res.clone().arrayBuffer()).byteLength;
      } catch {}
    }
  }
  return total;
}

export async function deleteCachedModel(file) {
  const cache = await openModelCache();
  if (!cache) return false;
  return cache.delete(cacheKey(file));
}

export async function clearAllCachedModels() {
  if (!isCacheSupported()) return false;
  return caches.delete(MODEL_CACHE_NAME);
}

async function gunzipBuffer(buf) {
  const bytes = new Uint8Array(buf, 0, Math.min(2, buf.byteLength));
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return buf;
  if (typeof DecompressionStream !== "function") {
    throw new Error("This browser does not support gzip decompression. Please update your browser.");
  }
  return new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
}

function mirrorCandidates(file) {
  const gz = file.endsWith(".gz") ? file : `${file}.gz`;
  const plain = file.replace(/\.gz$/, "");
  // Inside Capacitor native shell (capacitor:// / file:// / localhost without proxy), try direct HTTPS mirrors
  const origin = self.location?.origin || "";
  const isNative = /^capacitor:|^ionic:|^file:/i.test(origin);
  const bases = isNative ? MODEL_MIRRORS.slice(1) : MODEL_MIRRORS;
  const urls = [];
  for (const base of bases) {
    urls.push(base + gz);
    if (base === "/tinyasr/models/") urls.push(base + plain);
  }
  return urls;
}

/**
 * Fetches a model (gzipped or plain) from Cache API first, otherwise streams from mirrors,
 * saves it into the Cache API for offline use, and returns the decompressed ArrayBuffer.
 */
export async function fetchAndCacheModel(file, { approxMb = 30, onProgress, signal, decompress = true } = {}) {
  const cache = await openModelCache();
  const key = cacheKey(file);

  if (cache) {
    const cached = await cache.match(key);
    if (cached) {
      const buf = await cached.arrayBuffer();
      onProgress?.({ file, loaded: buf.byteLength, total: buf.byteLength, fromCache: true, stage: "ready" });
      return decompress ? gunzipBuffer(buf) : buf;
    }
  }

  let lastErr = null;
  const urls = mirrorCandidates(file);

  for (const url of urls) {
    try {
      const res = await fetch(url, { signal });
      if (!res.ok) {
        lastErr = new Error(`${url}: HTTP ${res.status}`);
        continue;
      }
      const total = Number(res.headers.get("content-length")) || Math.round(approxMb * 1e6);
      const reader = res.body?.getReader?.();
      let rawBuf;

      if (reader) {
        const chunks = [];
        let got = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          chunks.push(value);
          got += value.byteLength;
          onProgress?.({ file, loaded: got, total: Math.max(total, got), fromCache: false, stage: "downloading" });
        }
        rawBuf = await new Blob(chunks).arrayBuffer();
      } else {
        rawBuf = await res.arrayBuffer();
        onProgress?.({ file, loaded: rawBuf.byteLength, total: rawBuf.byteLength, fromCache: false, stage: "downloading" });
      }

      if (rawBuf.byteLength < 64) {
        lastErr = new Error(`${url}: empty response`);
        continue;
      }

      if (cache) {
        try {
          await cache.put(
            key,
            new Response(rawBuf.slice(0), {
              headers: {
                "Content-Type": "application/gzip",
                "Content-Length": String(rawBuf.byteLength),
                "X-SwarType-Cached-At": String(Date.now()),
              },
            })
          );
        } catch (storageErr) {
          console.warn("Could not persist model in Cache API:", storageErr);
        }
      }

      onProgress?.({ file, loaded: rawBuf.byteLength, total: rawBuf.byteLength, fromCache: false, stage: "ready" });
      return decompress ? gunzipBuffer(rawBuf) : rawBuf;
    } catch (err) {
      if (err?.name === "AbortError") throw err;
      lastErr = err;
    }
  }

  throw lastErr || new Error(`Could not download ${file}`);
}

/**
 * Checks whether all starter files (VAD, language detector, paragraph helper, EN, HI/Hinglish) are cached locally.
 */
export async function getStarterPackStatus() {
  const cached = new Set(await listCachedModels());
  const missing = STARTER_PACK_FILES.filter((f) => !cached.has(f));
  return {
    cached: missing.length === 0,
    cachedCount: STARTER_PACK_FILES.length - missing.length,
    totalCount: STARTER_PACK_FILES.length,
    missing,
  };
}

/**
 * One-tap batch downloader for a set of model files with unified progress reporting.
 */
export async function downloadPackBatch(files, sizeMap = {}, { onProgress, signal } = {}) {
  const totalBytes = files.reduce((sum, f) => sum + (sizeMap[f] || 32) * 1e6, 0);
  const doneBytes = new Map();

  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    const approxMb = sizeMap[file] || 32;
    await fetchAndCacheModel(file, {
      approxMb,
      decompress: false,
      signal,
      onProgress: ({ loaded, total }) => {
        doneBytes.set(file, Math.min(loaded, total || approxMb * 1e6));
        const current = [...doneBytes.values()].reduce((a, b) => a + b, 0);
        const estTotal = Math.max(totalBytes, current);
        onProgress?.({
          file,
          index: i + 1,
          count: files.length,
          loaded: current,
          total: estTotal,
          percent: Math.min(100, Math.round((current / estTotal) * 100)),
        });
      },
    });
    doneBytes.set(file, approxMb * 1e6);
  }
}
