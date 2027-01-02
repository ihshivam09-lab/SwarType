const { app, BrowserWindow, Tray, Menu, globalShortcut, session, shell, nativeImage } = require("electron");
const http = require("node:http");
const https = require("node:https");
const fs = require("node:fs");
const path = require("node:path");

const PREFERRED_PORT = 41739;
const MODEL_MIRRORS = [
  "https://dkaraush.github.io/tinyasr/models/",
  "https://huggingface.co/TelegramMessenger/TinyASR/resolve/main/models/",
];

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

let mainWindow = null;
let tray = null;
let localServer = null;
let serverUrl = null;
let isQuitting = false;

function getDistDir() {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, "dist");
  }
  return path.resolve(__dirname, "..", "dist");
}

function getModelsCacheDir() {
  const dir = path.join(app.getPath("userData"), "models");
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

function setSecurityHeaders(res) {
  // Required for SharedArrayBuffer & multi-threaded WASM speech engine
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  res.setHeader("Cross-Origin-Embedder-Policy", "require-corp");
  res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
  res.setHeader("X-Content-Type-Options", "nosniff");
}

function safeResolve(baseDir, relPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(relPath.split("?")[0]);
  } catch {
    return null;
  }
  const normalized = path.normalize(decoded).replace(/^(\.\.(\/|\\|$))+/, "");
  const full = path.resolve(baseDir, "." + path.sep + normalized);
  if (full !== baseDir && !full.startsWith(baseDir + path.sep)) {
    return null;
  }
  return full;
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
  setSecurityHeaders(res);
  res.setHeader("Content-Type", MIME[ext] || "application/octet-stream");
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

function fetchWithRedirects(url, method, redirectsLeft, callback) {
  const client = url.startsWith("https:") ? https : http;
  const req = client.request(url, { method, headers: { "User-Agent": "SwarType-Desktop/2.0" } }, (upRes) => {
    const status = upRes.statusCode || 500;
    if (status >= 300 && status < 400 && upRes.headers.location && redirectsLeft > 0) {
      upRes.resume();
      const nextUrl = new URL(upRes.headers.location, url).toString();
      fetchWithRedirects(nextUrl, method, redirectsLeft - 1, callback);
      return;
    }
    callback(null, upRes);
  });
  req.on("error", (err) => callback(err));
  req.end();
}

function proxyAndCacheModel(req, res, safeName) {
  const cacheDir = getModelsCacheDir();
  const cachedPath = path.join(cacheDir, safeName);
  if (fs.existsSync(cachedPath) && fs.statSync(cachedPath).size > 0) {
    serveFile(req, res, cachedPath, "public, max-age=31536000, immutable");
    return;
  }

  const method = req.method === "HEAD" ? "HEAD" : "GET";
  const tryMirror = (idx) => {
    if (idx >= MODEL_MIRRORS.length) {
      if (!res.headersSent) {
        setSecurityHeaders(res);
        res.writeHead(502, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Could not reach offline voice model server. Check your internet connection.");
      }
      return;
    }
    const targetUrl = MODEL_MIRRORS[idx] + safeName;
    fetchWithRedirects(targetUrl, method, 5, (err, upRes) => {
      if (err || !upRes || (upRes.statusCode || 500) >= 400) {
        if (upRes) upRes.resume();
        tryMirror(idx + 1);
        return;
      }

      setSecurityHeaders(res);
      const headers = {
        "Content-Type": upRes.headers["content-type"] || MIME[path.extname(safeName)] || "application/octet-stream",
        "Cache-Control": "public, max-age=31536000, immutable",
      };
      if (upRes.headers["content-length"]) {
        headers["Content-Length"] = upRes.headers["content-length"];
      }
      res.writeHead(upRes.statusCode || 200, headers);

      if (method === "HEAD") {
        upRes.resume();
        res.end();
        return;
      }

      const partPath = cachedPath + ".part";
      const fileOut = fs.createWriteStream(partPath);
      let failed = false;

      fileOut.on("error", () => {
        failed = true;
      });
      upRes.on("error", () => {
        failed = true;
        fileOut.destroy();
        try { fs.unlinkSync(partPath); } catch {}
      });
      upRes.pipe(fileOut);
      upRes.pipe(res);

      fileOut.on("finish", () => {
        fileOut.close(() => {
          if (!failed) {
            try { fs.renameSync(partPath, cachedPath); } catch {}
          } else {
            try { fs.unlinkSync(partPath); } catch {}
          }
        });
      });
    });
  };

  tryMirror(0);
}

function startLocalServer() {
  const distDir = getDistDir();

  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const urlPath = (req.url || "/").split("?")[0];

      if (urlPath === "/api/health") {
        setSecurityHeaders(res);
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: true, app: "SwarType", desktop: true }));
        return;
      }

      if (urlPath.startsWith("/tinyasr/models/")) {
        const raw = urlPath.slice("/tinyasr/models/".length);
        let safeName = "";
        try {
          safeName = path.basename(decodeURIComponent(raw));
        } catch {
          safeName = "";
        }
        if (!safeName || !/^[a-zA-Z0-9._-]+$/.test(safeName)) {
          res.writeHead(400);
          res.end("Invalid model filename");
          return;
        }
        proxyAndCacheModel(req, res, safeName);
        return;
      }

      const target = urlPath === "/" ? "index.html" : urlPath.slice(1);
      const full = safeResolve(distDir, target);
      if (!full) {
        res.writeHead(403);
        res.end("Forbidden");
        return;
      }
      if (!fs.existsSync(full) && !path.extname(target)) {
        serveFile(req, res, path.join(distDir, "index.html"));
        return;
      }
      const cache = full.endsWith(".wasm") ? "public, max-age=86400" : "no-cache";
      serveFile(req, res, full, cache);
    });

    const listenOn = (port) => {
      server.once("error", (err) => {
        if (err.code === "EADDRINUSE" && port !== 0) {
          listenOn(0);
        } else {
          reject(err);
        }
      });
      server.listen(port, "127.0.0.1", () => {
        const addr = server.address();
        localServer = server;
        serverUrl = `http://127.0.0.1:${addr.port}`;
        resolve(serverUrl);
      });
    };

    listenOn(PREFERRED_PORT);
  });
}

function getAppIconPath() {
  const ico = path.join(__dirname, "icon.ico");
  const png = path.join(__dirname, "icon.png");
  if (process.platform === "win32" && fs.existsSync(ico)) return ico;
  return fs.existsSync(png) ? png : undefined;
}

function showMainWindow() {
  if (!mainWindow) {
    createWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function triggerSpeakToggle() {
  showMainWindow();
  if (!mainWindow) return;
  mainWindow.webContents.executeJavaScript(`
    (() => {
      const btn = document.getElementById("homeStartBtn") || document.getElementById("speakActionBtn");
      if (btn) btn.click();
    })();
  `).catch(() => {});
}

function createWindow() {
  const iconPath = getAppIconPath();

  mainWindow = new BrowserWindow({
    width: 460,
    height: 820,
    minWidth: 380,
    minHeight: 620,
    title: "Swar Type",
    backgroundColor: "#eef6ff",
    icon: iconPath,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });

  mainWindow.loadURL(serverUrl);

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url) && !url.startsWith(serverUrl)) {
      shell.openExternal(url);
      return { action: "deny" };
    }
    return { action: "allow" };
  });

  mainWindow.on("close", (event) => {
    if (!isQuitting && tray) {
      event.preventDefault();
      mainWindow.hide();
    }
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

function createTray() {
  const iconPath = getAppIconPath();
  if (!iconPath) return;
  const img = nativeImage.createFromPath(iconPath);
  tray = new Tray(img.resize({ width: 16, height: 16 }));
  tray.setToolTip("Swar Type — Voice Typing (Ctrl+Shift+Space)");

  const menu = Menu.buildFromTemplate([
    { label: "Open Swar Type", click: () => showMainWindow() },
    { label: "Start / Stop Speaking (Ctrl+Shift+Space)", click: () => triggerSpeakToggle() },
    { type: "separator" },
    {
      label: "Quit Swar Type",
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);

  tray.setContextMenu(menu);
  tray.on("click", () => showMainWindow());
  tray.on("double-click", () => showMainWindow());
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => showMainWindow());

  app.whenReady().then(async () => {
    // Allow microphone & clipboard access seamlessly on Swar Type's local loopback origin
    const allowPerm = (perm) =>
      perm === "media" ||
      perm === "microphone" ||
      perm === "audioCapture" ||
      perm === "clipboard-read" ||
      perm === "clipboard-sanitized-write";

    session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
      callback(allowPerm(permission));
    });
    session.defaultSession.setPermissionCheckHandler((_wc, permission) => {
      return allowPerm(permission);
    });

    await startLocalServer();
    createWindow();
    createTray();

    try {
      globalShortcut.register("CommandOrControl+Shift+Space", () => triggerSpeakToggle());
    } catch {}
  });

  app.on("activate", () => showMainWindow());

  app.on("before-quit", () => {
    isQuitting = true;
    globalShortcut.unregisterAll();
    if (localServer) {
      try { localServer.close(); } catch {}
    }
  });

  app.on("window-all-closed", () => {
    if (isQuitting || !tray) {
      app.quit();
    }
  });
}
