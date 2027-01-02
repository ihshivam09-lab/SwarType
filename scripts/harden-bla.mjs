import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const BLA_VERSION = "3.16.0";

if (process.env.SKIP_BLA === "1") {
  console.log("[BLA] Skipping hardening because SKIP_BLA=1");
  process.exit(0);
}

const distDir = path.join(ROOT, "dist");
if (!fs.existsSync(distDir)) {
  console.error("[BLA] dist/ directory not found. Run build-static.mjs first.");
  process.exit(1);
}

const configPath = path.join(ROOT, "bla.config.json");
const config = fs.existsSync(configPath) ? JSON.parse(fs.readFileSync(configPath, "utf8")) : {};
const intensity = config.intensity || "balanced";
const seed = config.seed || "bla-swartype";
const exclude = Array.isArray(config.exclude)
  ? config.exclude.join(",")
  : "android/**,tinyasr/**,electron/**,scripts/**,api/**";

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "swartype-bla-state-"));
const localBlaCli = "/home/antigravity/bla/dist/cli.js";
const useLocal = fs.existsSync(localBlaCli);

const cmd = useLocal ? process.execPath : process.platform === "win32" ? "npx.cmd" : "npx";
const prefixArgs = useLocal ? [localBlaCli] : ["--yes", `bla-agents@${BLA_VERSION}`];
const args = [
  ...prefixArgs,
  "harden",
  ".",
  "--intensity",
  intensity,
  "--seed",
  seed,
  "--exclude",
  exclude,
  "--apply",
  "--json",
];

try {
  console.log(`[BLA] Hardening dist/ (intensity: ${intensity}, version: ${BLA_VERSION})...`);
  const res = spawnSync(cmd, args, {
    cwd: ROOT,
    env: { ...process.env, BLA_STATE_DIR: stateDir },
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    shell: !useLocal && process.platform === "win32",
  });

  if (res.error) {
    throw res.error;
  }

  let report = null;
  try {
    report = JSON.parse(res.stdout || "{}");
  } catch {
    console.error("[BLA] Failed to parse report JSON:");
    if (res.stdout) console.error(res.stdout.slice(0, 1200));
    if (res.stderr) console.error(res.stderr.slice(0, 1200));
    process.exit(res.status || 1);
  }

  if (!report.overallSuccess || (report.failedCount || 0) > 0) {
    console.error("[BLA] Hardening failed:", {
      overallSuccess: report.overallSuccess,
      failedCount: report.failedCount,
      nextSteps: report.nextSteps,
    });
    process.exit(res.status || 1);
  }

  const inMB = ((report.outputSize?.inputBytes || 0) / 1e6).toFixed(2);
  const outMB = ((report.outputSize?.outputBytes || 0) / 1e6).toFixed(2);
  const scores = (report.artifacts || []).map((a) => a.defenseScore).filter((s) => typeof s === "number");
  const minScore = scores.length ? Math.min(...scores) : 0;
  const maxScore = scores.length ? Math.max(...scores) : 0;

  console.log(
    `[BLA] Protected ${report.hardenedCount} artifacts (score ${minScore}-${maxScore}/100, size ${inMB} MB -> ${outMB} MB).`
  );
} finally {
  fs.rmSync(stateDir, { recursive: true, force: true });
  fs.rmSync(path.join(ROOT, ".bla-hardened"), { recursive: true, force: true });
}
