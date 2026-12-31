import http from "node:http";
import https from "node:https";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, "public");
const LOCAL_TINYASR = path.join(__dirname, "tinyasr");
const SIBLING_TINYASR = path.resolve(__dirname, "..", "tinyasr");
const TINYASR_WEB_DIR = fs.existsSync(path.join(LOCAL_TINYASR, "web", "tinyasr.wasm"))
  ? path.join(LOCAL_TINYASR, "web")
  : path.join(SIBLING_TINYASR, "web");

const MODEL_DIRS = [
  path.join(LOCAL_TINYASR, "models"),
  path.join(SIBLING_TINYASR, "models"),
];

const UPSTREAM_MODELS_BASE = "https://dkaraush.github.io/tinyasr/models/";
const PORT = Number(process.env.PORT || 4173);

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".wasm": "application/wasm",
  ".gz": "application/gzip",
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".ogg": "audio/ogg",
  ".webm": "audio/webm",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
};

function setSecurityHeaders(res) {
  // Required for SharedArrayBuffer & multi-threaded tinyasr-mt.wasm
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  res.setHeader("Cross-Origin-Embedder-Policy", "require-corp");
  res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
  res.setHeader("X-Content-Type-Options", "nosniff");
}

function safeResolve(baseDir, relPath) {
  const decoded = decodeURIComponent(relPath.split("?")[0]);
  const normalized = path.normalize(decoded).replace(/^(\.\.(\/|\\|$))+/, "");
  const full = path.resolve(baseDir, "." + path.sep + normalized);
  if (full !== baseDir && !full.startsWith(baseDir + path.sep)) {
    return null;
  }
  return full;
}

function findLocalModel(rel) {
  for (const dir of MODEL_DIRS) {
    if (!fs.existsSync(dir)) continue;
    const candidate = safeResolve(dir, rel);
    if (candidate && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate;
    }
  }
  return null;
}

function listLocalModels() {
  const seen = new Set();
  for (const dir of MODEL_DIRS) {
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) {
      if (f.endsWith(".gz") || f.endsWith(".tzf")) seen.add(f);
    }
  }
  return [...seen].sort();
}

function serveFile(req, res, filePath, cacheControl = "no-cache") {
  let stat;
  try {
    stat = fs.statSync(filePath);
    if (stat.isDirectory()) {
      filePath = path.join(filePath, "index.html");
      stat = fs.statSync(filePath);
    }
  } catch {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not found");
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME[ext] || "application/octet-stream";
  setSecurityHeaders(res);
  res.setHeader("Content-Type", contentType);
  res.setHeader("Accept-Ranges", "bytes");
  res.setHeader("Cache-Control", cacheControl);

  const range = req.headers.range;
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (match) {
      const start = match[1] ? parseInt(match[1], 10) : 0;
      const end = match[2] ? parseInt(match[2], 10) : stat.size - 1;
      if (start >= stat.size || end >= stat.size || start > end) {
        res.writeHead(416, { "Content-Range": `bytes */${stat.size}` });
        res.end();
        return;
      }
      res.writeHead(206, {
        "Content-Range": `bytes ${start}-${end}/${stat.size}`,
        "Content-Length": end - start + 1,
      });
      if (req.method === "HEAD") return res.end();
      fs.createReadStream(filePath, { start, end }).pipe(res);
      return;
    }
  }

  res.writeHead(200, { "Content-Length": stat.size });
  if (req.method === "HEAD") return res.end();
  fs.createReadStream(filePath).pipe(res);
}

function proxyUpstreamModel(req, res, rel) {
  const safeName = path.basename(decodeURIComponent(rel.split("?")[0]));
  if (!/^[a-zA-Z0-9._-]+$/.test(safeName)) {
    res.writeHead(400);
    return res.end("Invalid model filename");
  }
  const upstreamUrl = UPSTREAM_MODELS_BASE + safeName;
  const upstreamReq = https.request(upstreamUrl, { method: req.method === "HEAD" ? "HEAD" : "GET" }, (upRes) => {
    setSecurityHeaders(res);
    if (upRes.statusCode >= 300 && upRes.statusCode < 400 && upRes.headers.location) {
      res.writeHead(upRes.statusCode, { Location: upRes.headers.location });
      return res.end();
    }
    const headers = {
      "Content-Type": upRes.headers["content-type"] || MIME[path.extname(safeName)] || "application/octet-stream",
      "Cache-Control": "public, max-age=86400",
    };
    if (upRes.headers["content-length"]) headers["Content-Length"] = upRes.headers["content-length"];
    res.writeHead(upRes.statusCode || 502, headers);
    if (req.method === "HEAD") return res.end();
    upRes.pipe(res);
  });
  upstreamReq.on("error", () => {
    if (!res.headersSent) {
      res.writeHead(502, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Model not available locally and upstream mirror could not be reached.");
    }
  });
  upstreamReq.end();
}

const server = http.createServer((req, res) => {
  const urlPath = (req.url || "/").split("?")[0];

  if (urlPath === "/api/health") {
    setSecurityHeaders(res);
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
    const hasTinyAsr = fs.existsSync(path.join(TINYASR_WEB_DIR, "tinyasr.wasm"));
    const models = listLocalModels();
    res.end(
      JSON.stringify({
        ok: true,
        app: "SwarType",
        tinyasrAvailable: hasTinyAsr,
        localModelFileCount: models.length,
        upstreamFallback: UPSTREAM_MODELS_BASE,
        tinyasrPath: "/tinyasr/web/",
        modelsPath: "/tinyasr/models/",
      })
    );
    return;
  }

  if (urlPath.startsWith("/tinyasr/web/")) {
    const rel = urlPath.slice("/tinyasr/web/".length);
    const full = safeResolve(TINYASR_WEB_DIR, rel);
    if (!full) {
      res.writeHead(403);
      return res.end("Forbidden");
    }
    const cache = full.endsWith(".wasm") ? "public, max-age=86400" : "no-cache";
    return serveFile(req, res, full, cache);
  }

  if (urlPath.startsWith("/tinyasr/models/")) {
    const rel = urlPath.slice("/tinyasr/models/".length);
    const local = findLocalModel(rel);
    if (local) return serveFile(req, res, local, "public, max-age=86400");
    return proxyUpstreamModel(req, res, rel);
  }

  const target = urlPath === "/" ? "index.html" : urlPath.slice(1);
  const full = safeResolve(PUBLIC_DIR, target);
  if (!full) {
    res.writeHead(403);
    return res.end("Forbidden");
  }
  if (!fs.existsSync(full) && !path.extname(target)) {
    return serveFile(req, res, path.join(PUBLIC_DIR, "index.html"));
  }
  serveFile(req, res, full);
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`SwarType (exact TinyASR WASM + Open UI) listening at http://localhost:${PORT}`);
  console.log(`Serving unmodified TinyASR WASM from ${TINYASR_WEB_DIR}`);
});
