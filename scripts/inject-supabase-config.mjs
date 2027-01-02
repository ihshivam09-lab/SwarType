// Injects public Supabase Web config from environment variables into dist/js/supabase-config.js during build.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const target = path.join(ROOT, "dist", "js", "supabase-config.js");

if (!fs.existsSync(target)) {
  console.log("[Supabase] dist/js/supabase-config.js not found — skipping injection.");
  process.exit(0);
}

const url = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || "").trim();
const anonKey = (process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY || "").trim();

if (!url || !anonKey) {
  console.log("[Supabase] No env override set — keeping configured supabase-config.js defaults.");
  process.exit(0);
}

const content = `// Generated at build time by scripts/inject-supabase-config.mjs
export const SUPABASE_CONFIG = ${JSON.stringify({ url, anonKey }, null, 2)};

export const LEGAL_VERSION = "2027-01-02";

export function isSupabaseConfigured() {
  return Boolean(
    SUPABASE_CONFIG &&
      typeof SUPABASE_CONFIG.url === "string" &&
      /^https:\\/\\/[a-z0-9-]+\\.supabase\\.co$/i.test(SUPABASE_CONFIG.url.trim()) &&
      typeof SUPABASE_CONFIG.anonKey === "string" &&
      SUPABASE_CONFIG.anonKey.trim().length > 20
  );
}
`;

fs.writeFileSync(target, content, "utf8");
console.log("[Supabase] Injected SUPABASE_URL & SUPABASE_ANON_KEY into dist/js/supabase-config.js.");
