// Firebase client configuration for Swar Type (project: swar-type).
// Note: Firebase Web SDK config values are public client identifiers.
// Access control is strictly enforced by firestore.rules, Authorized Domains, and App Check.

const isVercelProd =
  typeof window !== "undefined" &&
  window.location?.hostname === "swartype.vercel.app";

export const FIREBASE_CONFIG = globalThis.__SWAR_FIREBASE_CONFIG__ || {
  apiKey: "AIzaSyBhYzTfjzYQGHCS9Bmz3EmD6ueLxTzRCu4",
  authDomain: isVercelProd ? "swartype.vercel.app" : "swar-type.firebaseapp.com",
  projectId: "swar-type",
  storageBucket: "swar-type.firebasestorage.app",
  messagingSenderId: "688379670195",
  appId: "1:688379670195:web:209c6d2a1b1fd146d30ac6",
  measurementId: "G-3NF7R6H52H",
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
