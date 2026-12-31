import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const PUBLIC_DIR = path.join(ROOT, "public");
const TINYASR_WEB = path.join(ROOT, "tinyasr", "web");
const DIST_DIR = path.join(ROOT, "dist");

fs.rmSync(DIST_DIR, { recursive: true, force: true });
fs.mkdirSync(DIST_DIR, { recursive: true });

// Copy public web app assets
fs.cpSync(PUBLIC_DIR, DIST_DIR, { recursive: true });

// Copy exact unmodified TinyASR web assets (WASM binaries, sw.js, index.html)
const distTinyAsrWeb = path.join(DIST_DIR, "tinyasr", "web");
fs.mkdirSync(distTinyAsrWeb, { recursive: true });
fs.cpSync(TINYASR_WEB, distTinyAsrWeb, { recursive: true });

console.log(`Built SwarType static bundle -> ${DIST_DIR}`);
console.log(`Included exact unmodified TinyASR WASM assets -> ${distTinyAsrWeb}`);
