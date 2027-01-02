import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const target = path.join(ROOT, "dist", "js", "firebase-config.js");

const envConfig = {
  apiKey: process.env.FIREBASE_API_KEY || "",
  authDomain: process.env.FIREBASE_AUTH_DOMAIN || "",
  projectId: process.env.FIREBASE_PROJECT_ID || "",
  storageBucket: process.env.FIREBASE_STORAGE_BUCKET || "",
  messagingSenderId: process.env.FIREBASE_MESSAGING_SENDER_ID || "",
  appId: process.env.FIREBASE_APP_ID || "",
};
const appCheckSiteKey = process.env.FIREBASE_APP_CHECK_SITE_KEY || "";

const hasAll = Boolean(envConfig.apiKey && envConfig.projectId && envConfig.appId);
if (!hasAll) {
  console.log("[Firebase] Env vars not set yet — keeping placeholder firebase-config.js in dist/.");
  process.exit(0);
}

const content = `// Generated at build time from environment variables.
export const FIREBASE_CONFIG = ${JSON.stringify(envConfig, null, 2)};
export const APP_CHECK_SITE_KEY = ${JSON.stringify(appCheckSiteKey)};
export const LEGAL_VERSION = "2027-01-02";
export function isFirebaseConfigured() {
  return Boolean(FIREBASE_CONFIG.apiKey && FIREBASE_CONFIG.projectId && FIREBASE_CONFIG.appId);
}
`;

fs.mkdirSync(path.dirname(target), { recursive: true });
fs.writeFileSync(target, content, "utf8");
console.log(`[Firebase] Injected config for project "${envConfig.projectId}" into dist/js/firebase-config.js.`);
