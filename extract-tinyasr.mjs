import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LOCAL_INDEX = path.join(__dirname, "tinyasr", "web", "index.html");
const SIBLING_INDEX = path.resolve(__dirname, "..", "tinyasr", "web", "index.html");
const TINYASR_INDEX = fs.existsSync(LOCAL_INDEX) ? LOCAL_INDEX : SIBLING_INDEX;
const OUT_DIR = path.join(__dirname, "public", "vendor", "tinyasr");
const OUT_JSON = path.join(OUT_DIR, "runtime.json");

if (!fs.existsSync(TINYASR_INDEX)) {
  console.error(`Missing tinyasr/web/index.html. Checked:\n  - ${LOCAL_INDEX}\n  - ${SIBLING_INDEX}`);
  process.exit(1);
}

const html = fs.readFileSync(TINYASR_INDEX, "utf8");
const sourceHash = crypto.createHash("sha256").update(html).digest("hex");

function extractScriptBlock(id) {
  const re = new RegExp(`<script\\s+id="${id}"\\s+type="text/plain">([\\s\\S]*?)</script>`);
  const m = re.exec(html);
  if (!m) throw new Error(`Could not find script block #${id} in tinyasr/web/index.html`);
  return m[1].trim();
}

function extractBetween(startMarker, endMarker) {
  const s = html.indexOf(startMarker);
  if (s === -1) throw new Error(`Start marker not found: ${startMarker}`);
  const e = html.indexOf(endMarker, s);
  if (e === -1) throw new Error(`End marker not found: ${endMarker}`);
  return html.slice(s, e).trim();
}

// Extract exact unmodified worker scripts & registry definitions directly from tinyasr/web/index.html
const threadsSrc = extractScriptBlock("threads-src");
const workerSrc = extractScriptBlock("worker-src");
const helperSrc = extractScriptBlock("helper-src");
const lidSrc = extractScriptBlock("lid-src");

const modelsBlock = extractBetween("const MODELS = [", "// fetches name.gz");
const namesBlock = extractBetween("const NAMES = {", "// tinylid runs once");
const lidConstsBlock = extractBetween("const LID_AT = [", "const auto = () =>");

const registryFn = new Function(
  `${modelsBlock}\n${namesBlock}\n${lidConstsBlock}\nreturn { MODELS, NAMES, MODEL_OF, LID_AT, LID_MOVE };`
);
const { MODELS, NAMES, MODEL_OF, LID_AT, LID_MOVE } = registryFn();

fs.mkdirSync(OUT_DIR, { recursive: true });
const payload = {
  extractedAt: new Date().toISOString(),
  sourceFile: "tinyasr/web/index.html",
  sourceSha256: sourceHash,
  threadsSrc,
  workerSrc,
  helperSrc,
  lidSrc,
  MODELS,
  NAMES,
  MODEL_OF,
  LID_AT,
  LID_MOVE,
};

fs.writeFileSync(OUT_JSON, JSON.stringify(payload, null, 2), "utf8");
console.log(
  `Extracted exact unmodified TinyASR runtime (${MODELS.length} model packs, ${Object.keys(MODEL_OF).length} auto-detect languages, sha256:${sourceHash.slice(0, 12)}) -> ${OUT_JSON}`
);
