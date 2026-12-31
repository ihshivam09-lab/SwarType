import fs from "node:fs";
import path from "node:path";
import https from "node:https";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.resolve(__dirname, "..", "tinyasr", "models");
const UPSTREAM = "https://dkaraush.github.io/tinyasr/models/";

// Default starter packs: VAD, paragraph splitter, language ID, English/Russian/Ukrainian, and Hindi/Marathi/Urdu.
// Pass --all to download all model packs (~1.3 GB).
const CORE_FILES = [
  "silero_vad.onnx.gz",
  "tinypar.tpar.gz",
  "tinylid.bin.gz",
  "en-ru-uk.tzf.gz",
  "hi-mr-ur.tzf.gz",
];

function download(file) {
  return new Promise((resolve, reject) => {
    const dest = path.join(OUT_DIR, file);
    if (fs.existsSync(dest) && fs.statSync(dest).size > 0) {
      console.log(`✓ Already exists: ${file}`);
      return resolve();
    }
    const url = UPSTREAM + file;
    console.log(`↓ Downloading ${file}...`);
    https.get(url, (res) => {
      if (res.statusCode !== 200) {
        return reject(new Error(`${file}: HTTP ${res.statusCode}`));
      }
      const stream = fs.createWriteStream(dest);
      res.pipe(stream);
      stream.on("finish", () => {
        stream.close();
        console.log(`✓ Saved ${file}`);
        resolve();
      });
      stream.on("error", reject);
    }).on("error", reject);
  });
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const args = process.argv.slice(2);
  let files = CORE_FILES;

  if (args.includes("--all")) {
    const runtimePath = path.resolve(__dirname, "..", "public", "vendor", "tinyasr", "runtime.json");
    const runtime = JSON.parse(fs.readFileSync(runtimePath, "utf8"));
    files = [...new Set([...CORE_FILES, ...runtime.MODELS.map((m) => `${m.file}.gz`)])];
  } else if (args.length) {
    files = args;
  }

  for (const f of files) {
    await download(f);
  }
  console.log(`Done. Models saved to ${OUT_DIR}`);
}

main().catch((err) => {
  console.error("Download failed:", err.message);
  process.exit(1);
});
