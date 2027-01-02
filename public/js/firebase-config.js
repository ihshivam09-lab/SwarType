// Firebase client configuration for Swar Type.
// Replaced automatically at build time from environment variables via scripts/inject-firebase-config.mjs
// (FIREBASE_API_KEY, FIREBASE_AUTH_DOMAIN, FIREBASE_PROJECT_ID, FIREBASE_STORAGE_BUCKET,
// FIREBASE_MESSAGING_SENDER_ID, FIREBASE_APP_ID).

export const FIREBASE_CONFIG = globalThis.__SWAR_FIREBASE_CONFIG__ || {
  apiKey: "",
  authDomain: "",
  projectId: "",
  storageBucket: "",
  messagingSenderId: "",
  appId: "",
};

export const APP_CHECK_SITE_KEY = globalThis.__SWAR_APP_CHECK_SITE_KEY__ || "";

export const LEGAL_VERSION = "2027-01-02";

export function isFirebaseConfigured() {
  return Boolean(
    FIREBASE_CONFIG &&
      FIREBASE_CONFIG.apiKey &&
      FIREBASE_CONFIG.projectId &&
      FIREBASE_CONFIG.appId
  );
}
