import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const ELECTRON_DIR = path.join(ROOT, "electron");
const STAGE_DIR = path.join(ELECTRON_DIR, "stage");
const BLA_VERSION = "3.16.0";
const applyInPlace = process.argv.includes("--apply-ci");

const configPath = path.join(ROOT, "bla.config.json");
const config = fs.existsSync(configPath) ? JSON.parse(fs.readFileSync(configPath, "utf8")) : {};
const intensity = config.intensity || "balanced";
const seed = config.seed || "bla-swartype";

const localBlaCli = "/home/antigravity/bla/dist/cli.js";
const useLocal = fs.existsSync(localBlaCli);
const cmd = useLocal ? process.execPath : process.platform === "win32" ? "npx.cmd" : "npx";
const prefixArgs = useLocal ? [localBlaCli] : ["--yes", `bla-agents@${BLA_VERSION}`];

fs.rmSync(STAGE_DIR, { recursive: true, force: true });
fs.mkdirSync(STAGE_DIR, { recursive: true });

for (const file of ["main.cjs", "preload.cjs"]) {
  const inputPath = path.join(ELECTRON_DIR, file);
  const outPath = path.join(STAGE_DIR, file);
  console.log(`[BLA] Protecting electron/${file} (intensity: ${intensity})...`);

  const res = spawnSync(
    cmd,
    [...prefixArgs, "protect", inputPath, "-o", outPath, "--intensity", intensity, "--seed", seed, "--json"],
    {
      cwd: ROOT,
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
      shell: !useLocal && process.platform === "win32",
    }
  );

  if (res.status !== 0 || !fs.existsSync(outPath)) {
    console.error(`[BLA] Failed protecting electron/${file}`);
    if (res.stdout) console.error(res.stdout.slice(0, 1200));
    if (res.stderr) console.error(res.stderr.slice(0, 1200));
    process.exit(res.status || 1);
  }

  const check = spawnSync(process.execPath, ["--check", outPath], { encoding: "utf8" });
  if (check.status !== 0) {
    console.error(`[BLA] Syntax check failed for hardened ${file}:`, check.stderr);
    process.exit(1);
  }

  const inBytes = fs.statSync(inputPath).size;
  const outBytes = fs.statSync(outPath).size;
  console.log(`[BLA] electron/${file} protected (${inBytes} B -> ${outBytes} B).`);

  if (applyInPlace) {
    fs.copyFileSync(outPath, inputPath);
  }
}

if (applyInPlace) {
  console.log("[BLA] Replaced electron/main.cjs and electron/preload.cjs with hardened versions for CI packaging.");
} else {
  console.log(`[BLA] Staged hardened Electron files in ${STAGE_DIR}`);
}
