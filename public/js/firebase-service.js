// Firebase Authentication & Cloud Firestore sync module for Swar Type.
// Uses Firebase v11 modular ESM CDN (CORP-compatible with COEP: require-corp).
import { FIREBASE_CONFIG, APP_CHECK_SITE_KEY, LEGAL_VERSION, isFirebaseConfigured } from "./firebase-config.js";

const FB_VER = "11.0.2";
const APP_CDN = `https://www.gstatic.com/firebasejs/${FB_VER}/firebase-app.js`;
const AUTH_CDN = `https://www.gstatic.com/firebasejs/${FB_VER}/firebase-auth.js`;
const FS_CDN = `https://www.gstatic.com/firebasejs/${FB_VER}/firebase-firestore.js`;
const APPCHECK_CDN = `https://www.gstatic.com/firebasejs/${FB_VER}/firebase-app-check.js`;

let initialized = false;
let fbApp = null;
let auth = null;
let db = null;
let sdkAuth = null;
let sdkFs = null;

function todayKey() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function isCloudAvailable() {
  return isFirebaseConfigured();
}

export async function initFirebase() {
  if (!isFirebaseConfigured()) {
    return { configured: false, auth: null, db: null };
  }
  if (initialized) {
    return { configured: true, auth, db };
  }
  const [{ initializeApp }, authMod, fsMod] = await Promise.all([
    import(APP_CDN),
    import(AUTH_CDN),
    import(FS_CDN),
  ]);
  fbApp = initializeApp(FIREBASE_CONFIG);

  // Enable Firebase App Check (reCAPTCHA Enterprise) when site key is configured
  if (APP_CHECK_SITE_KEY) {
    try {
      const appCheckMod = await import(APPCHECK_CDN);
      appCheckMod.initializeAppCheck(fbApp, {
        provider: new appCheckMod.ReCaptchaEnterpriseProvider(APP_CHECK_SITE_KEY),
        isTokenAutoRefreshEnabled: true,
      });
    } catch {
      // Fail gracefully if offline or App Check CDN blocked during local dev
    }
  }

  auth = authMod.getAuth(fbApp);
  if (typeof authMod.setPersistence === "function" && authMod.browserLocalPersistence) {
    try {
      await authMod.setPersistence(auth, authMod.browserLocalPersistence);
    } catch {
      // Continue with default persistence in restricted WebViews
    }
  }
  db = fsMod.getFirestore(fbApp);
  sdkAuth = authMod;
  sdkFs = fsMod;
  initialized = true;
  return { configured: true, auth, db };
}

export function onAuthChange(callback) {
  if (!initialized || !auth || !sdkAuth) {
    return () => {};
  }
  return sdkAuth.onAuthStateChanged(auth, callback);
}

export async function resolveRedirectResult() {
  if (!initialized || !auth || !sdkAuth) return { user: null, error: null };
  try {
    const res = await sdkAuth.getRedirectResult(auth);
    return { user: res?.user || null, error: null };
  } catch (error) {
    return { user: null, error };
  }
}

export function getCurrentUser() {
  return auth?.currentUser || null;
}

export async function signUpWithEmail({ name, email, password }) {
  const { auth: a } = await initFirebase();
  if (!a) throw new Error("Firebase is not connected yet. Add your Firebase project keys to enable accounts.");
  const cred = await sdkAuth.createUserWithEmailAndPassword(a, email.trim(), password);
  const cleanName = (name || "").trim().slice(0, 120);
  if (cleanName) {
    await sdkAuth.updateProfile(cred.user, { displayName: cleanName });
    try {
      await cred.user.reload();
    } catch {}
  }
  return auth.currentUser || cred.user;
}

export async function signInWithEmail({ email, password }) {
  const { auth: a } = await initFirebase();
  if (!a) throw new Error("Firebase is not connected yet. Add your Firebase project keys to enable accounts.");
  const cred = await sdkAuth.signInWithEmailAndPassword(a, email.trim(), password);
  return cred.user;
}

export async function signInWithGoogle() {
  const { auth: a } = await initFirebase();
  if (!a) throw new Error("Firebase is not connected yet. Add your Firebase project keys to enable Google Sign-In.");
  const provider = new sdkAuth.GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  const isCoopIsolated = Boolean(globalThis.crossOriginIsolated);
  const isMobile = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || "");
  if (isCoopIsolated || isMobile) {
    // Under COOP: same-origin (required for multi-threaded WASM) or mobile browsers/WebViews,
    // signInWithRedirect is reliable and avoids cross-origin popup blocking.
    await sdkAuth.signInWithRedirect(a, provider);
    return null;
  }
  try {
    const cred = await sdkAuth.signInWithPopup(a, provider);
    return cred.user;
  } catch (err) {
    const code = err?.code || "";
    if (code === "auth/popup-closed-by-user") throw err;
    if (
      code === "auth/popup-blocked" ||
      code === "auth/cancelled-popup-request" ||
      code === "auth/operation-not-supported-in-this-environment" ||
      code === "auth/internal-error"
    ) {
      await sdkAuth.signInWithRedirect(a, provider);
      return null;
    }
    throw err;
  }
}

export async function signOutUser() {
  if (!initialized || !auth || !sdkAuth) return;
  await sdkAuth.signOut(auth);
}

function buildSafeStats(state) {
  const today = todayKey();
  let totalWords = 0;
  let dailyWords = 0;
  for (const item of state.history || []) {
    const txt = (item.cleaned || item.raw || "").trim();
    const count = txt ? txt.split(/\s+/).length : 0;
    totalWords += count;
    const d = new Date(item.ts || 0);
    const k = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    if (k === today) dailyWords += count;
  }
  return { totalWords, dailyWords, dailyDate: today };
}

function buildUserDocPayload(user, state, isCreate) {
  const now = Date.now();
  const allowedModes = ["clean", "raw", "message", "list"];
  const quickMode = allowedModes.includes(state.quickMode) ? state.quickMode : "clean";
  const payload = {
    uid: user.uid,
    email: String(user.email || "user@swartype.app").slice(0, 254),
    displayName: String(user.displayName || "").slice(0, 120),
    photoURL: user.photoURL && /^https?:\/\//i.test(user.photoURL) ? user.photoURL.slice(0, 1024) : "",
    language: String(state.model === "auto" ? "auto" : state.lang || "en").slice(0, 32),
    quickMode,
    dictionary: (state.dictionary || []).slice(0, 500),
    snippets: (state.snippets || []).slice(0, 500),
    stats: buildSafeStats(state),
    legalAccepted: true,
    legalAcceptedAt: now,
    legalVersion: LEGAL_VERSION,
    updatedAt: now,
  };
  if (isCreate) {
    payload.createdAt = now;
  }
  return payload;
}

export async function ensureUserProfile(user, state) {
  if (!initialized || !db || !sdkFs || !user) return null;
  const ref = sdkFs.doc(db, "users", user.uid);
  const snap = await sdkFs.getDoc(ref);
  if (!snap.exists()) {
    const payload = buildUserDocPayload(user, state, true);
    await sdkFs.setDoc(ref, payload);
    return payload;
  }
  const existing = snap.data() || {};
  const nextDisplayName = String(user.displayName || existing.displayName || "").slice(0, 120);
  const nextPhoto = user.photoURL && /^https?:\/\//i.test(user.photoURL)
    ? user.photoURL.slice(0, 1024)
    : String(existing.photoURL || "").slice(0, 1024);
  const nextEmail = String(user.email || existing.email || "user@swartype.app").slice(0, 254);

  const mergedPayload = buildUserDocPayload(
    { uid: user.uid, email: nextEmail, displayName: nextDisplayName, photoURL: nextPhoto },
    state,
    false
  );
  // Preserve original createdAt if present
  if (existing.createdAt !== undefined) {
    mergedPayload.createdAt = existing.createdAt;
  }
  await sdkFs.setDoc(ref, mergedPayload, { merge: true });
  return mergedPayload;
}

export async function syncProfileToCloud(user, state) {
  if (!initialized || !db || !sdkFs || !user) return;
  const ref = sdkFs.doc(db, "users", user.uid);
  const snap = await sdkFs.getDoc(ref);
  const payload = buildUserDocPayload(user, state, !snap.exists());
  if (snap.exists()) {
    await sdkFs.updateDoc(ref, payload);
  } else {
    await sdkFs.setDoc(ref, payload);
  }
}

export async function syncNoteToCloud(user, note) {
  if (!initialized || !db || !sdkFs || !user || !note?.id) return;
  const noteId = String(note.id).slice(0, 128);
  const ref = sdkFs.doc(db, "users", user.uid, "notes", noteId);
  const payload = {
    id: noteId,
    ts: Number(note.ts || Date.now()),
    appId: String(note.appId || "docs").slice(0, 40),
    mode: String(note.mode || "clean").slice(0, 40),
    lang: String(note.lang || "en").slice(0, 32),
    raw: String(note.raw || "").slice(0, 50000),
    cleaned: String(note.cleaned || note.raw || "").slice(0, 50000),
    fillersRemoved: Math.max(0, Number(note.fillersRemoved || 0)),
    corrections: Math.max(0, Number(note.corrections || 0)),
    dictionaryHits: Math.max(0, Number(note.dictionaryHits || 0)),
    snippetsExpanded: Array.isArray(note.snippetsExpanded)
      ? note.snippetsExpanded.slice(0, 100).map((s) => String(s).slice(0, 200))
      : [],
    isSample: Boolean(note.isSample),
    updatedAt: Date.now(),
  };
  await sdkFs.setDoc(ref, payload, { merge: true });
}

export async function deleteNoteFromCloud(user, noteId) {
  if (!initialized || !db || !sdkFs || !user || !noteId) return;
  const ref = sdkFs.doc(db, "users", user.uid, "notes", String(noteId).slice(0, 128));
  await sdkFs.deleteDoc(ref);
}

export async function fetchNotesFromCloud(user) {
  if (!initialized || !db || !sdkFs || !user) return [];
  const col = sdkFs.collection(db, "users", user.uid, "notes");
  const q = sdkFs.query(col, sdkFs.orderBy("ts", "desc"), sdkFs.limit(100));
  const snap = await sdkFs.getDocs(q);
  const out = [];
  snap.forEach((docSnap) => out.push(docSnap.data()));
  return out;
}

export async function syncDictionaryWordToCloud(user, entry) {
  if (!initialized || !db || !sdkFs || !user || !entry?.id || !entry?.term) return;
  const wordId = String(entry.id).slice(0, 128);
  const ref = sdkFs.doc(db, "users", user.uid, "dictionary", wordId);
  const payload = {
    id: wordId,
    term: String(entry.term).trim().slice(0, 120),
    alias: String(entry.alias || "").trim().slice(0, 120),
    enabled: Boolean(entry.enabled !== false),
    updatedAt: Date.now(),
  };
  await sdkFs.setDoc(ref, payload, { merge: true });
}

export async function deleteDictionaryWordFromCloud(user, wordId) {
  if (!initialized || !db || !sdkFs || !user || !wordId) return;
  const ref = sdkFs.doc(db, "users", user.uid, "dictionary", String(wordId).slice(0, 128));
  await sdkFs.deleteDoc(ref);
}

/**
 * Reads subscription status strictly from server-managed, read-only Firestore entitlements.
 * Clients cannot write to users/{uid}/entitlements/{id} — only verified backend / Play Billing can.
 */
export async function getVerifiedEntitlements(user) {
  const fallback = { isPro: false, subscriptionTier: "free", source: "default" };
  if (!initialized || !db || !sdkFs || !user) return fallback;
  try {
    const ref = sdkFs.doc(db, "users", user.uid, "entitlements", "subscription");
    const snap = await sdkFs.getDoc(ref);
    if (!snap.exists()) return fallback;
    const data = snap.data() || {};
    return {
      isPro: Boolean(data.isPro === true),
      subscriptionTier: typeof data.subscriptionTier === "string" ? data.subscriptionTier : "free",
      source: "server",
    };
  } catch {
    return fallback;
  }
}

export function friendlyAuthError(err) {
  const code = err?.code || "";
  if (code === "auth/invalid-credential" || code === "auth/wrong-password" || code === "auth/user-not-found") {
    return "Incorrect email or password. Please try again.";
  }
  if (code === "auth/email-already-in-use") {
    return "This email already has an account. Switch to Sign In.";
  }
  if (code === "auth/weak-password") {
    return "Password must be at least 6 characters long.";
  }
  if (code === "auth/invalid-email") {
    return "Please enter a valid email address.";
  }
  if (code === "auth/network-request-failed") {
    return "Check your internet connection and try again.";
  }
  if (code === "auth/popup-closed-by-user") {
    return "Google sign-in was cancelled.";
  }
  if (code === "auth/unauthorized-domain") {
    return "This domain is not yet authorized in Firebase Authentication.";
  }
  return err?.message || "Something went wrong. Please try again.";
}
