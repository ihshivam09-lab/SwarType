// On-device voice engine browser bridge.

const WASM_BASE = "/tinyasr/web/";
const IS_NATIVE_APP = Boolean(globalThis.Capacitor?.isNativePlatform?.());
const MODEL_BASE = IS_NATIVE_APP
  ? "https://dkaraush.github.io/tinyasr/models/"
  : "/tinyasr/models/";

// Exact CODES map for on-device audio
const CODES = { nn: "no-Nynorsk", kmr: "ku-Kurmanji", ckb: "ku-Sorani" };

const baseTag = (t) => t.split("-")[0].toLowerCase();

function isMobileOrConstrained() {
  const ua = navigator.userAgent || "";
  const mobile = /Android|iPhone|iPad|iPod|Mobile/i.test(ua);
  const lowMem = typeof navigator.deviceMemory === "number" && navigator.deviceMemory <= 4;
  return mobile || lowMem;
}

function variantName(tag) {
  const p = tag.split("-").slice(1);
  if (!p.length) return null;
  const ui = navigator.language || "en";
  const dn = (type) => {
    try {
      return new Intl.DisplayNames([ui], { type, fallback: "none" });
    } catch {
      return null;
    }
  };
  const known = p.map((s) => {
    try {
      return /^[A-Za-z]{4}$/.test(s)
        ? dn("script")?.of(s)
        : /^([A-Za-z]{2}|\d{3})$/.test(s)
          ? dn("region")?.of(s)
          : undefined;
    } catch {
      return undefined;
    }
  });
  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
  return (known.every(Boolean) ? known.map((s) => s.charAt(0).toUpperCase() + s.slice(1)) : p.map(cap)).join(", ");
}

async function fetchWithRetry(url, retries = 2) {
  let lastErr;
  for (let i = 0; i <= retries; i++) {
    try {
      const r = await fetch(url);
      if (r.ok) return r;
      if (r.status === 404) return r; // caller handles 404 fallback
      lastErr = new Error(`${url}: HTTP ${r.status}`);
    } catch (err) {
      lastErr = err;
    }
    if (i < retries) await new Promise((res) => setTimeout(res, 600 * (i + 1)));
  }
  throw lastErr || new Error(`Failed to fetch ${url}`);
}

const MODEL_CACHE_NAME = "swartype-models-v1";
const DIRECT_MODEL_MIRRORS = [
  "https://dkaraush.github.io/tinyasr/models/",
  "https://huggingface.co/TelegramMessenger/TinyASR/resolve/main/models/",
];

function modelCacheKey(filename) {
  return `${self.location.origin}/__swartype_model_cache__/${filename}.gz`;
}

async function saveModelToCache(filename, arrayBuffer) {
  if (typeof caches === "undefined" || !arrayBuffer || !arrayBuffer.byteLength) return;
  try {
    const cache = await caches.open(MODEL_CACHE_NAME);
    await cache.put(
      modelCacheKey(filename),
      new Response(arrayBuffer, {
        headers: {
          "Content-Type": "application/gzip",
          "Content-Length": String(arrayBuffer.byteLength),
        },
      })
    );
  } catch {}
}

async function isModelCached(filename) {
  if (typeof caches === "undefined") return false;
  try {
    const clean = String(filename || "").replace(/\.gz$/, "");
    const cache = await caches.open(MODEL_CACHE_NAME);
    const hit = await cache.match(modelCacheKey(clean));
    return Boolean(hit);
  } catch {
    return false;
  }
}

async function fetchModelFile(url, { skipCacheWrite = false } = {}) {
  const filename = url.split("/").pop().replace(/\.gz$/, "");
  const cacheKey = modelCacheKey(filename);
  if (typeof caches !== "undefined") {
    try {
      const cache = await caches.open(MODEL_CACHE_NAME);
      const hit = await cache.match(cacheKey);
      if (hit) {
        hit._swarFromCache = true;
        return hit;
      }
    } catch {}
  }

  const isNative = /^capacitor:|^ionic:|^file:/i.test(self.location?.origin || "")
    || Boolean(globalThis.Capacitor?.isNativePlatform?.());
  const candidates = isNative
    ? [
        ...DIRECT_MODEL_MIRRORS.map((base) => `${base}${filename}.gz`),
        `${url}.gz`,
        url,
      ]
    : [
        `${url}.gz`,
        url,
        ...DIRECT_MODEL_MIRRORS.map((base) => `${base}${filename}.gz`),
      ];

  let lastErr;
  for (const candidate of candidates) {
    try {
      const r = await fetchWithRetry(candidate, 1);
      if (r.ok) {
        // Return immediately so caller can stream real-time 0% -> 100% progress.
        // Callers that stream via getReader() write the completed buffer to CacheStorage afterward.
        r._swarFromCache = false;
        r._swarShouldCache = !skipCacheWrite && candidate.endsWith(".gz");
        r._swarCacheFilename = filename;
        return r;
      }
      lastErr = new Error(`${candidate}: ${r.status}`);
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error(`${url}: unavailable`);
}

async function gunzip(buf) {
  const b = new Uint8Array(buf, 0, Math.min(2, buf.byteLength));
  if (b[0] !== 0x1f || b[1] !== 0x8b) return buf;
  if (typeof DecompressionStream !== "function") {
    throw new Error("This browser does not support DecompressionStream for compressed voice models. Please update Chrome/Safari/Firefox.");
  }
  return new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
}

const getBytes = (url) =>
  fetchWithRetry(url).then((r) => {
    if (!r.ok) throw new Error(`${url}: ${r.status}`);
    return r.arrayBuffer();
  });

// Exact relaxed-SIMD selection logic for on-device audio with safe plain fallback
const pickWasm = (name) =>
  getBytes(`${WASM_BASE}${name}-relaxed.wasm`)
    .catch(() => null)
    .then((b) => {
      try {
        if (b && WebAssembly.validate(b)) return b;
      } catch {}
      return getBytes(`${WASM_BASE}${name}.wasm`);
    });

// Exact speechOnly VAD prefilter for language detection for on-device audio
function speechOnly(a) {
  const hop = 480;
  const nf = Math.floor(a.length / hop);
  if (!nf) return a.subarray(0, 0);
  const db = new Float32Array(nf);
  for (let f = 0; f < nf; f++) {
    let e = 0;
    for (let i = f * hop; i < (f + 1) * hop; i++) e += a[i] * a[i];
    db[f] = 10 * Math.log10(e / hop + 1e-12);
  }
  const floor = [...db].sort((x, y) => x - y)[Math.floor(nf * 0.1)];
  const thr = Math.max(floor + 12, -55);
  const pad = Math.round(0.2 / 0.03);
  const keep = new Uint8Array(nf);
  for (let f = 0; f < nf; f++) {
    if (db[f] > thr) {
      for (let g = Math.max(0, f - pad); g <= Math.min(nf - 1, f + pad); g++) keep[g] = 1;
    }
  }
  const out = new Float32Array(keep.reduce((s, k) => s + k, 0) * hop);
  let o = 0;
  for (let f = 0; f < nf; f++) {
    if (keep[f]) {
      out.set(a.subarray(f * hop, (f + 1) * hop), o);
      o += hop;
    }
  }
  return out;
}

export function encodeWav(chunks) {
  const n = chunks.reduce((a, c) => a + c.length, 0);
  const b = new DataView(new ArrayBuffer(44 + 2 * n));
  const putStr = (o, t) => [...t].forEach((ch, i) => b.setUint8(o + i, ch.charCodeAt(0)));
  putStr(0, "RIFF");
  b.setUint32(4, 36 + 2 * n, true);
  putStr(8, "WAVEfmt ");
  b.setUint32(16, 16, true);
  b.setUint16(20, 1, true);
  b.setUint16(22, 1, true);
  b.setUint32(24, 16000, true);
  b.setUint32(28, 32000, true);
  b.setUint16(32, 2, true);
  b.setUint16(34, 16, true);
  putStr(36, "data");
  b.setUint32(40, 2 * n, true);
  let o = 44;
  for (const c of chunks) {
    for (const v of c) {
      b.setInt16(o, Math.max(-1, Math.min(1, v)) * 32767, true);
      o += 2;
    }
  }
  return new Blob([b], { type: "audio/wav" });
}

export function joinWordTokens(words) {
  if (!words || !words.length) return "";
  let out = "";
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (w.text === "\n" || w.text === "\n\n") {
      out += w.text;
      continue;
    }
    const needSpace = i > 0 && !w.join && !out.endsWith("\n") && out.length > 0;
    out += (needSpace ? " " : "") + w.text;
  }
  return out;
}

export class VoiceEngine {
  constructor(callbacks = {}) {
    this.cb = callbacks;
    this.runtime = null;
    this.worker = null;
    this.lid = null;
    this.lidLangs = null;
    this.lidSeq = 0;
    this.lidWait = {};
    this.loaded = {};
    this.loading = {};
    this.ready = false;
    this.initializing = false;
    this.initError = null;
    this.initTimer = null;
    this.safeMode = isMobileOrConstrained();
    this.threads =
      !this.safeMode && self.crossOriginIsolated && typeof SharedArrayBuffer === "function"
        ? Math.min(4, navigator.hardwareConcurrency || 1)
        : 1;
    this.actualThreads = 1;
    this.recording = null;
    this.recAudio = [];
    this.fileMode = false;
    this.selectedModel = "auto";
    this.selectedLang = "en";
    this.whisperMode = false;
    this.whisperGain = 2.4;
    this.rawMic = !isMobileOrConstrained(); // Mobile mics often require browser gain/processing
    this.frozenWords = [];
    this.openWords = [];
    this.tailWords = [];
  }

  get MODELS() {
    return this.runtime?.MODELS || [];
  }

  get NAMES() {
    return this.runtime?.NAMES || {};
  }

  get MODEL_OF() {
    return this.runtime?.MODEL_OF || {};
  }

  get totalLanguageCount() {
    const set = new Set();
    for (const m of this.MODELS) {
      for (const l of m.langs) set.add(l);
    }
    return set.size;
  }

  langName(l) {
    const b = baseTag(l);
    const v = variantName(l);
    const name =
      this.NAMES[b] ||
      (() => {
        try {
          return new Intl.DisplayNames(["en"], { type: "language" }).of(b);
        } catch {
          return b;
        }
      })();
    return v ? `${name} (${v})` : name;
  }

  variantOf(M, l) {
    const v = M.langs.filter((t) => baseTag(t) === l);
    let picked = null;
    try {
      picked = localStorage.getItem("tinyasr.variant." + l);
    } catch {}
    return v.includes(picked) ? picked : v[0] || l;
  }

  codeFor(file, l) {
    const M = this.MODELS.find((m) => m.file === file);
    if (!M) return l;
    const mapped = CODES[l] || l;
    return M.langs.includes(mapped) ? mapped : this.variantOf(M, mapped);
  }

  savedLang() {
    let l = null;
    try {
      l = localStorage.getItem("tinyasr.lang");
    } catch {}
    return l && l in this.MODEL_OF ? l : null;
  }

  lastLang() {
    const l = this.savedLang();
    const ui = (navigator.language || "en").slice(0, 2);
    return l || (ui in this.MODEL_OF ? ui : "en");
  }

  saveLang(l) {
    try {
      localStorage.setItem("tinyasr.lang", l);
    } catch {}
  }

  spawnWorker(scriptBody) {
    const src = URL.createObjectURL(
      new Blob([this.runtime.threadsSrc, "\n", scriptBody], { type: "text/javascript" })
    );
    const w = new Worker(src);
    const release = () => URL.revokeObjectURL(src);
    w.addEventListener("message", release, { once: true });
    w.addEventListener("error", release, { once: true });
    return w;
  }

  terminateWorkers() {
    clearTimeout(this.initTimer);
    if (this.worker) {
      try { this.worker.terminate(); } catch {}
      this.worker = null;
    }
    if (this.lid) {
      try { this.lid.terminate(); } catch {}
      this.lid = null;
    }
    this.lidLangs = null;
    this.loaded = {};
    this.loading = {};
  }

  async init({ forceSingleThread = false } = {}) {
    if (this.initializing) return;
    this.initializing = true;
    this.ready = false;
    this.initError = null;
    this.terminateWorkers();

    if (forceSingleThread) {
      this.safeMode = true;
      this.threads = 1;
    } else if (!this.safeMode && self.crossOriginIsolated && typeof SharedArrayBuffer === "function") {
      this.threads = Math.min(4, navigator.hardwareConcurrency || 1);
    } else {
      this.threads = 1;
    }

    try {
      this.cb.onStatus?.("Loading voice engine…", "loading");
      if (!this.runtime) {
        const res = await fetchWithRetry("/vendor/tinyasr/runtime.json");
        if (!res.ok) throw new Error(`Failed to load voice engine manifest (${res.status})`);
        this.runtime = await res.json();
      }

      const [wasm, vad, para, mt] = await Promise.all([
        pickWasm("tinyasr"),
        fetchModelFile(MODEL_BASE + "silero_vad.onnx").then((r) => r.arrayBuffer()).then(gunzip),
        fetchModelFile(MODEL_BASE + "tinypar.tpar").then((r) => r.arrayBuffer()).then(gunzip).catch(() => null),
        this.threads > 1 ? pickWasm("tinyasr-mt").catch(() => null) : null,
      ]);

      this.worker = this.spawnWorker(this.runtime.workerSrc);
      this.worker.onmessage = (ev) => this.handleWorkerMessage(ev);
      this.worker.onerror = (err) => {
        const msg = err?.message || "Voice engine failed to start.";
        // Automatically fall back to single-thread WASM once if multi-threaded boot crashed
        if (!this.ready && this.threads > 1) {
          console.warn("MT worker crashed, retrying in single-thread safe mode:", msg);
          this.initializing = false;
          this.init({ forceSingleThread: true });
          return;
        }
        this.initError = msg;
        this.initializing = false;
        clearTimeout(this.initTimer);
        this.cb.onInitError?.(msg);
        this.cb.onError?.(msg);
        this.cb.onStatus?.("Engine error", "error");
      };

      // Guard against silent worker hang (especially on constrained mobile WebViews)
      this.initTimer = setTimeout(() => {
        if (!this.ready) {
          if (this.threads > 1) {
            console.warn("MT worker timed out, retrying in single-thread safe mode");
            this.initializing = false;
            this.init({ forceSingleThread: true });
          } else {
            const msg = "Voice engine took too long to start. Tap Retry to reload.";
            this.initError = msg;
            this.initializing = false;
            this.cb.onInitError?.(msg);
            this.cb.onStatus?.("Engine error", "error");
          }
        }
      }, 20000);

      const transfers = [wasm, vad];
      if (para) transfers.push(para);
      if (mt) transfers.push(mt);

      this.worker.postMessage(
        {
          type: "init",
          wasm,
          vad,
          para,
          mt,
          threads: this.threads,
          helper: this.runtime.helperSrc,
        },
        transfers
      );
    } catch (err) {
      const msg = err?.message || String(err);
      this.initError = msg;
      this.initializing = false;
      clearTimeout(this.initTimer);
      this.cb.onInitError?.(msg);
      this.cb.onStatus?.("Engine error", "error");
      throw err;
    }
  }

  // Boot tinylid AFTER main worker is ready so mobile RAM/bandwidth never collide during startup
  async bootLid() {
    if (this.lid) return;
    try {
      const useThreads = !this.safeMode && this.actualThreads > 1 ? Math.min(2, this.actualThreads) : 1;
      const [wasm, model, mt] = await Promise.all([
        pickWasm("tinyasr"),
        fetchModelFile(MODEL_BASE + "tinylid.bin").then((r) => r.arrayBuffer()).then(gunzip),
        useThreads > 1 ? pickWasm("tinyasr-mt").catch(() => null) : null,
      ]);
      this.lid = this.spawnWorker(this.runtime.lidSrc);
      this.lid.onmessage = (ev) => {
        const m = ev.data;
        if (m.type === "ready") {
          this.lidLangs = m.langs;
          this.cb.onLidReady?.(m.langs, m.threads);
        } else if (m.type === "probs") {
          this.lidWait[m.id]?.(m.probs);
          delete this.lidWait[m.id];
        }
      };
      this.lid.onerror = (err) => {
        console.warn("Auto-detect error (non-fatal):", err?.message || err);
        this.lid = null;
      };
      const transfers = [wasm, model];
      if (mt) transfers.push(mt);
      this.lid.postMessage(
        {
          type: "init",
          wasm,
          model,
          mt,
          threads: useThreads,
          helper: this.runtime.helperSrc,
        },
        transfers
      );
    } catch (err) {
      console.warn("Auto-detect unavailable (non-fatal):", err);
    }
  }

  handleWorkerMessage(ev) {
    const m = ev.data;
    if (m.type === "ready") {
      clearTimeout(this.initTimer);
      this.initializing = false;
      this.ready = true;
      this.initError = null;
      this.actualThreads = m.threads || 1;
      this.cb.onInitError?.(null);
      this.cb.onReady?.({
        threads: this.actualThreads,
        isolated: Boolean(self.crossOriginIsolated),
        sha256: this.runtime.sourceSha256,
        models: this.MODELS,
        safeMode: this.safeMode,
      });
      this.cb.onStatus?.(
        `Ready · ${this.actualThreads > 1 ? `${this.actualThreads} threads` : "1 thread"} · ${this.MODELS.length} packs`,
        "ready"
      );
      // Boot language auto-detection cleanly after main engine is ready
      this.bootLid();
    } else if (m.type === "loaded") {
      this.loaded[m.file] = true;
      this.cb.onDownload?.(null);
      this.cb.onModelLoaded?.(m.file, m.ms);
      this.loading[m.file]?.done();
    } else if (m.type === "error") {
      const msg = m.text || "Voice engine error";
      if (!this.ready && this.threads > 1) {
        this.initializing = false;
        this.init({ forceSingleThread: true });
        return;
      }
      if (!this.ready) {
        this.initError = msg;
        this.initializing = false;
        clearTimeout(this.initTimer);
        this.cb.onInitError?.(msg);
      }
      // Reject any pending model loads cleanly so UI doesn't hang
      for (const key of Object.keys(this.loading)) {
        this.loading[key]?.fail?.(new Error(msg));
        delete this.loading[key];
      }
      this.cb.onDownload?.(null);
      this.cb.onError?.(msg);
      this.cb.onStatus?.("Engine error", "error");
    } else if (m.type === "events") {
      if (m.reset) {
        this.frozenWords = [];
        this.openWords = [];
        this.tailWords = [];
      }
      for (const e of m.ev) {
        if (e.type === "commit") {
          this.frozenWords.push(...e.words);
          this.openWords = [];
          this.tailWords = [];
          this.cb.onCommit?.(e.words, joinWordTokens(e.words));
        } else if (e.type === "replace") {
          this.frozenWords = [...e.words];
          this.openWords = [];
          this.tailWords = [];
          this.cb.onReplace?.(e.words, joinWordTokens(e.words));
        } else if (e.type === "partial") {
          this.openWords = e.open || [];
          this.tailWords = e.tail || [];
        }
      }
      this.cb.onTranscriptUpdate?.({
        frozen: this.frozenWords,
        open: this.openWords,
        tail: this.tailWords,
        frozenText: joinWordTokens(this.frozenWords),
        openText: joinWordTokens(this.openWords),
        tailText: joinWordTokens(this.tailWords),
      });
    } else if (m.type === "stopped") {
      const fullText = joinWordTokens(this.frozenWords);
      const audioBlob = this.recAudio.length ? encodeWav(this.recAudio) : null;
      this.cb.onStopped?.({
        text: fullText,
        words: [...this.frozenWords],
        audioBlob,
        lang: this.currentLang || this.lastLang(),
      });
    } else if (m.type === "progress") {
      this.cb.onFileProgress?.(m.done, m.lang);
    } else if (m.type === "filedone") {
      this.cb.onFileDone?.({
        rtf: m.rtf,
        lang: m.lang,
        text: joinWordTokens(this.frozenWords),
        words: [...this.frozenWords],
      });
    }
  }

  getModel(index) {
    const M = this.MODELS[index];
    if (!M) return Promise.reject(new Error(`Invalid model index: ${index}`));
    if (this.loaded[M.file]) return Promise.resolve();
    if (this.loading[M.file]) return this.loading[M.file].p;

    let done, fail;
    const p = new Promise((res, rej) => {
      done = res;
      fail = rej;
    });
    this.loading[M.file] = { p, done, fail };

    (async () => {
      try {
        const r = await fetchModelFile(MODEL_BASE + M.file, { skipCacheWrite: true });
        const fromCache = Boolean(r._swarFromCache);
        const estimatedTotal = M.mb * 1e6;
        const rawHeaderLen = Number(r.headers.get("content-length")) || 0;
        let total = rawHeaderLen > 0 ? rawHeaderLen : estimatedTotal;
        let rawBuf;

        if (fromCache) {
          // Already saved offline on this device — load silently with zero download UI
          rawBuf = await r.arrayBuffer();
        } else {
          this.cb.onDownload?.({ file: M.file, name: M.name, loaded: 0, total, pct: 0, stage: "downloading" });
          const rd = r.body?.getReader?.();
          if (rd) {
            const parts = [];
            let got = 0;
            let lastEmitTs = 0;
            let lastPct = -1;
            for (;;) {
              const { done: d, value } = await rd.read();
              if (d) break;
              parts.push(value);
              got += value.length;
              if (got > total) total = got;
              const now = performance.now();
              const pct = Math.min(98, total > 0 ? Math.round((got / total) * 100) : 0);
              if (pct !== lastPct || now - lastEmitTs >= 65) {
                lastPct = pct;
                lastEmitTs = now;
                this.cb.onDownload?.({ file: M.file, name: M.name, loaded: got, total, pct, stage: "downloading" });
              }
            }
            total = Math.max(total, got);
            this.cb.onDownload?.({ file: M.file, name: M.name, loaded: got, total, pct: 99, stage: "initializing" });
            rawBuf = await new Blob(parts).arrayBuffer();
          } else {
            this.cb.onDownload?.({ file: M.file, name: M.name, loaded: 0, total, pct: 45, stage: "downloading" });
            rawBuf = await r.arrayBuffer();
            total = Math.max(total, rawBuf.byteLength);
          }
          // Save completed download to CacheStorage once so future launches never re-download
          if (r._swarShouldCache && r._swarCacheFilename) {
            saveModelToCache(r._swarCacheFilename, rawBuf.slice(0)).catch(() => {});
          }
          this.cb.onDownload?.({ file: M.file, name: M.name, loaded: total, total, pct: 99, stage: "initializing" });
        }
        const buf = await gunzip(rawBuf);
        this.worker.postMessage({ type: "model", file: M.file, buf }, [buf]);
      } catch (err) {
        delete this.loading[M.file];
        this.cb.onDownload?.(null);
        fail(err);
        this.cb.onError?.(`Could not download ${M.file}: ${err.message}`);
      }
    })();

    return p;
  }

  detect(x) {
    if (!this.lid || !this.lidLangs) return Promise.resolve(null);
    const id = ++this.lidSeq;
    return new Promise((res) => {
      this.lidWait[id] = (probs) => {
        if (!probs) return res(null);
        const top = [...probs]
          .map((p, i) => ({ lang: this.lidLangs[i], p }))
          .sort((a, b) => b.p - a.p)
          .slice(0, 5);
        res({ lang: top[0].lang, p: top[0].p, top });
      };
      this.lid.postMessage({ type: "predict", id, x }, [x.buffer]);
    });
  }

  async verdict(x, sec, minP) {
    const sp = speechOnly(x);
    if (sp.length < sec * 16000) return undefined;
    const r = await this.detect(sp.slice(0, sec * 16000));
    if (r) {
      r.sure = r.p >= minP && r.lang !== "other";
      this.cb.onLidUpdate?.(r, sec, minP);
    }
    return r;
  }

  likeliest(r) {
    return r.top.find((t) => t.lang in this.MODEL_OF && t.p >= 0.1) || null;
  }

  async getMicStream(raw) {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("Microphone API requires HTTPS and browser permission.");
    }
    const constraints = {
      audio: raw
        ? { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
        : { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    };
    return navigator.mediaDevices.getUserMedia(constraints);
  }

  async attachAudioWorklet(stream, onChunk) {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const proc = `class P extends AudioWorkletProcessor{constructor(){super();this.r=sampleRate/16000;this.t=0;this.p=0;this.q=0;this.o=[]}
process(i){const c=i[0][0];if(!c)return true;const r=this.r,n=c.length,x=new Float32Array(n);
for(let j=0;j<n;j++){const a=j>0?c[j-1]:this.p,b=c[j],d=j+1<n?c[j+1]:c[j];x[j]=r>=2?(a+b+d)/3:b}
let t=this.t;while(t<n-1){const k=Math.floor(t),f=t-k,a=k<0?this.q:x[k];this.o.push(a+(x[k+1]-a)*f);t+=r}
this.t=t-n;this.p=c[n-1];this.q=x[n-1];
if(this.o.length>=640){const o=Float32Array.from(this.o);this.o=[];this.port.postMessage(o,[o.buffer])}return true}}
registerProcessor("p",P)`;
    const workletUrl = URL.createObjectURL(new Blob([proc], { type: "text/javascript" }));
    try {
      await ctx.audioWorklet.addModule(workletUrl);
      const src = ctx.createMediaStreamSource(stream);
      const node = new AudioWorkletNode(ctx, "p");
      node.port.onmessage = (ev) => onChunk(ev.data);
      src.connect(node);
      if (ctx.state === "suspended") await ctx.resume();
      return { stream, ctx, node };
    } finally {
      URL.revokeObjectURL(workletUrl);
    }
  }

  closeMic(m) {
    if (!m) return;
    try { m.node?.disconnect(); } catch {}
    m.stream?.getTracks().forEach((t) => t.stop());
    m.ctx?.close().catch(() => {});
  }

  // Optional Whisper Mode gain boost applied BEFORE TinyASR receives audio chunks
  applyWhisperGain(chunk) {
    if (!this.whisperMode || this.whisperGain <= 1.01) return chunk;
    const g = this.whisperGain;
    const out = new Float32Array(chunk.length);
    for (let i = 0; i < chunk.length; i++) {
      out[i] = Math.tanh(chunk[i] * g);
    }
    return out;
  }

  async startRecording({ modelIndex = this.selectedModel, lang = this.selectedLang } = {}) {
    if (this.initError) {
      throw new Error(`Voice engine failed to load: ${this.initError}`);
    }
    if (!this.ready) {
      throw new Error("Voice engine is still loading — please wait a moment.");
    }
    if (this.recording) this.stopRecording();

    this.fileMode = false;
    this.frozenWords = [];
    this.openWords = [];
    this.tailWords = [];
    this.recAudio = [];

    const isAuto = modelIndex === "auto";
    const startLang = isAuto ? this.lastLang() : lang;
    const mi = isAuto ? this.MODEL_OF[startLang] : Number(modelIndex);
    const targetModel = this.MODELS[mi];
    if (!targetModel) throw new Error("Selected model pack is unavailable.");

    // Request mic permission IMMEDIATELY inside the user click gesture (critical on Android Chrome / Safari!)
    let raw = this.rawMic;
    let stream = null;
    try {
      stream = await this.getMicStream(raw);
    } catch (err) {
      // If raw constraints failed on mobile hardware, retry with standard browser audio
      if (raw && err?.name === "OverconstrainedError") {
        raw = false;
        stream = await this.getMicStream(false);
      } else {
        throw err;
      }
    }

    try {
      if (!this.loaded[targetModel.file]) {
        this.cb.onStatus?.(`Downloading ${targetModel.name} (${targetModel.mb} MB)…`, "loading");
      }
      await this.getModel(mi);
    } catch (err) {
      stream.getTracks().forEach((t) => t.stop());
      throw err;
    }

    this.currentLang = startLang;
    const rec = {
      lang: startLang,
      file: targetModel.file,
      step: 0,
      busy: false,
      done: false,
      confirmed: false,
      isAuto,
    };

    let peak = 0;
    let heard = 0;

    const onChunk = (rawChunk) => {
      const x = this.applyWhisperGain(rawChunk);
      let sq = 0;
      for (let i = 0; i < x.length; i++) {
        const v = x[i];
        sq += v * v;
        if (Math.abs(v) > peak) peak = Math.abs(v);
      }
      const rms = Math.sqrt(sq / Math.max(1, x.length));
      this.cb.onAudioLevel?.(Math.min(1, rms * 6.5), rms);

      heard += x.length;
      if (heard >= 2 * 16000 && peak < 0.001 && this.recording?.rec === rec) {
        if (raw) {
          raw = false;
          heard = 0;
          this.closeMic(this.recording);
          this.getMicStream(false)
            .then((s2) => this.attachAudioWorklet(s2, onChunk))
            .then((m) => {
              if (this.recording?.rec === rec) Object.assign(this.recording, m);
              else this.closeMic(m);
            })
            .catch((err) => this.cb.onError?.("Microphone: " + err.message));
        } else if (heard < 2 * 16000 + x.length) {
          this.cb.onStatus?.("No sound detected — check your mic input", "warn");
        }
      }

      this.recAudio.push(x.slice());
      this.worker.postMessage({ type: "audio", x }, [x.buffer]);
      if (rec.isAuto) this.autoStep(rec);
    };

    let micHandle;
    try {
      micHandle = await this.attachAudioWorklet(stream, onChunk);
    } catch (err) {
      stream.getTracks().forEach((t) => t.stop());
      throw new Error(`Audio pipeline error: ${err.message}`);
    }

    this.worker.postMessage({
      type: "start",
      file: targetModel.file,
      lang: this.codeFor(targetModel.file, startLang),
    });
    this.recording = { ...micHandle, rec };
    this.cb.onRecordingState?.(true, startLang, targetModel);
    this.cb.onStatus?.(
      isAuto
        ? `Listening · ${this.langName(startLang)} (auto)`
        : `Listening · ${this.langName(startLang)}`,
      "listening"
    );
  }

  autoStep(rec) {
    const LID_AT = this.runtime.LID_AT;
    if (rec.busy || rec.done || rec.step >= LID_AT.length) return;
    const [sec, minP] = LID_AT[rec.step];
    const n = this.recAudio.reduce((a, c) => a + c.length, 0);
    if (n < sec * 16000) return;
    rec.busy = true;
    const x = new Float32Array(n);
    let k = 0;
    for (const c of this.recAudio) {
      x.set(c, k);
      k += c.length;
    }
    this.verdict(x, sec, minP).then((r) => {
      rec.busy = false;
      if (r !== undefined) rec.step++;
      if (!r || !r.sure) return;
      if (!(r.lang in this.MODEL_OF)) return;
      if (r.lang === rec.lang) {
        rec.confirmed = true;
        this.saveLang(r.lang);
        if (this.recording?.rec === rec) {
          this.cb.onStatus?.(`Listening · ${this.langName(r.lang)} (${Math.round(100 * r.p)}%)`, "listening");
        }
        return;
      }
      if (rec.confirmed && r.p < 0.8) return;
      this.saveLang(r.lang);
      rec.confirmed = true;
      this.switchTo(rec, r, true);
    });
  }

  async finalCheck(rec) {
    if (rec.confirmed || !this.recAudio.length) return;
    const n = this.recAudio.reduce((a, c) => a + c.length, 0);
    const x = new Float32Array(n);
    let k = 0;
    for (const c of this.recAudio) {
      x.set(c, k);
      k += c.length;
    }
    const sec = speechOnly(x).length / 16000;
    if (sec < 0.5 || sec > 30) return;
    const r = await this.verdict(x, sec, 0.6);
    if (!r) return;
    if (r.sure) {
      if (!(r.lang in this.MODEL_OF)) return;
      this.saveLang(r.lang);
      if (r.lang !== rec.lang) this.switchTo(rec, r, true);
      return;
    }
    const t = this.likeliest(r);
    if (t && t.p >= this.runtime.LID_MOVE && t.lang !== rec.lang) {
      this.switchTo(rec, t, false);
    }
  }

  async switchTo(rec, r, sure = true) {
    const mi = this.MODEL_OF[r.lang];
    const M = this.MODELS[mi];
    if (!M) return;
    if (this.recording?.rec === rec) {
      this.cb.onStatus?.(
        `Switching to ${this.langName(r.lang)} (${Math.round(100 * r.p)}%)${this.loaded[M.file] ? "" : " · downloading"}`,
        "listening"
      );
    }
    await this.getModel(mi);
    if ((this.recording && this.recording.rec !== rec) || this.fileMode) return;
    rec.lang = r.lang;
    rec.file = M.file;
    this.currentLang = r.lang;
    const live = this.recording?.rec === rec;
    this.worker.postMessage({
      type: "replay",
      file: rec.file,
      lang: this.codeFor(rec.file, r.lang),
      chunks: this.recAudio.map((c) => c.slice()),
      finish: !live,
    });
    this.cb.onLanguageSwitch?.(r.lang, r.p, sure, M);
  }

  stopRecording() {
    if (!this.recording) return;
    const r = this.recording;
    this.recording = null;
    if (r.rec) r.rec.done = true;
    this.closeMic(r);
    this.cb.onAudioLevel?.(0, 0);
    if (r.rec?.isAuto) this.finalCheck(r.rec);
    this.worker.postMessage({ type: "stop" });
    this.cb.onRecordingState?.(false, this.currentLang || this.lastLang(), null);
    this.cb.onStatus?.("Finalizing…", "processing");
  }

  cancelRecording() {
    if (!this.recording) return;
    const r = this.recording;
    this.recording = null;
    if (r.rec) r.rec.done = true;
    this.closeMic(r);
    this.cb.onAudioLevel?.(0, 0);
    this.recAudio = [];
    this.frozenWords = [];
    this.openWords = [];
    this.tailWords = [];
    this.worker.postMessage({ type: "stop" });
    this.cb.onRecordingState?.(false, this.currentLang || this.lastLang(), null);
    this.cb.onStatus?.("Cancelled", "ready");
  }

  async transcribeFile(file) {
    if (this.initError) throw new Error(`Voice engine failed to load: ${this.initError}`);
    if (!this.ready) throw new Error("Voice engine is still loading.");
    if (this.recording) this.stopRecording();
    this.fileMode = true;
    this.frozenWords = [];
    this.openWords = [];
    this.tailWords = [];
    this.cb.onStatus?.(`Decoding ${file.name}…`, "processing");

    const tmp = new (window.AudioContext || window.webkitAudioContext)();
    const dec = await tmp.decodeAudioData(await file.arrayBuffer());
    await tmp.close();
    const off = new OfflineAudioContext(1, Math.ceil(dec.duration * 16000), 16000);
    const s = off.createBufferSource();
    s.buffer = dec;
    s.connect(off.destination);
    s.start();
    const x = (await off.startRendering()).getChannelData(0).slice();

    let L = this.selectedModel === "auto" ? null : this.selectedLang;
    let mi = this.selectedModel === "auto" ? null : Number(this.selectedModel);
    if (this.selectedModel === "auto") {
      const sp = speechOnly(x).length / 16000;
      let r = null;
      let first = null;
      for (const [sec, minP] of [[Math.min(30, sp), 0.6], ...[...this.runtime.LID_AT].reverse()]) {
        if (sec < 0.5) continue;
        r = await this.verdict(x, sec, minP);
        first = first || r;
        if (r?.sure) break;
      }
      if (r?.sure && r.lang in this.MODEL_OF) {
        L = r.lang;
        mi = this.MODEL_OF[L];
        this.saveLang(L);
      } else {
        const t = first && !first.sure ? this.likeliest(first) : null;
        if (t && (t.p >= this.runtime.LID_MOVE || !this.savedLang())) {
          L = t.lang;
          mi = this.MODEL_OF[L];
        } else {
          L = this.lastLang();
          mi = this.MODEL_OF[L];
        }
      }
    }
    const M = this.MODELS[mi];
    await this.getModel(mi);
    this.currentLang = L;
    this.cb.onStatus?.(`Transcribing · ${this.langName(L)}…`, "processing");
    this.worker.postMessage({ type: "file", file: M.file, x, lang: this.codeFor(M.file, L) }, [x.buffer]);
    return { lang: L, model: M, duration: dec.duration };
  }
}
