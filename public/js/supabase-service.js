// Supabase Email Authentication & Postgres Data Sync module for Swar Type.
// Uses @supabase/supabase-js v2 ESM CDN (CORP-compatible with COEP: require-corp).
import { SUPABASE_CONFIG, LEGAL_VERSION, isSupabaseConfigured } from "./supabase-config.js";

const SUPABASE_CDN = "https://esm.sh/@supabase/supabase-js@2";

let client = null;
let authSubscription = null;

function todayKey() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function normalizeUser(sbUser) {
  if (!sbUser) return null;
  const meta = sbUser.user_metadata || {};
  return {
    uid: String(sbUser.id || ""),
    id: String(sbUser.id || ""),
    email: String(sbUser.email || "").slice(0, 254),
    displayName: String(meta.full_name || meta.name || meta.display_name || sbUser.email?.split("@")[0] || "").slice(0, 120),
    photoURL: meta.avatar_url && /^https:\/\//i.test(meta.avatar_url) ? String(meta.avatar_url).slice(0, 1024) : "",
  };
}

export function isCloudAvailable() {
  return isSupabaseConfigured();
}

export async function initCloud() {
  if (!isSupabaseConfigured()) {
    return { configured: false, client: null };
  }
  if (client) {
    return { configured: true, client };
  }
  const { createClient } = await import(SUPABASE_CDN);
  client = createClient(SUPABASE_CONFIG.url.trim(), SUPABASE_CONFIG.anonKey.trim(), {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
      storageKey: "swartype.supabase.auth",
    },
  });
  return { configured: true, client };
}

export function onAuthChange(callback) {
  if (!client) return () => {};
  if (authSubscription) {
    try {
      authSubscription.unsubscribe();
    } catch {}
  }
  const { data } = client.auth.onAuthStateChange((_event, session) => {
    callback(normalizeUser(session?.user || null));
  });
  authSubscription = data?.subscription || null;
  // Also emit current session immediately
  client.auth
    .getSession()
    .then(({ data: sessionData }) => {
      callback(normalizeUser(sessionData?.session?.user || null));
    })
    .catch(() => {
      callback(null);
    });
  return () => {
    try {
      authSubscription?.unsubscribe();
    } catch {}
    authSubscription = null;
  };
}

export async function signUpWithEmail({ name, email, password }) {
  const { client: sb } = await initCloud();
  if (!sb) {
    throw new Error("Supabase is not connected yet. Connect Supabase to create an account.");
  }
  const cleanName = (name || "").trim().slice(0, 120);
  const { data, error } = await sb.auth.signUp({
    email: email.trim(),
    password,
    options: {
      data: {
        full_name: cleanName,
        display_name: cleanName,
        legal_accepted: true,
        legal_version: LEGAL_VERSION,
      },
    },
  });
  if (error) throw error;
  if (!data?.session && data?.user && !data.user.confirmed_at) {
    const confirmErr = new Error("Check your email inbox to confirm your account, then sign in.");
    confirmErr.code = "auth/email-confirmation-required";
    throw confirmErr;
  }
  return normalizeUser(data?.user || data?.session?.user || null);
}

export async function signInWithEmail({ email, password }) {
  const { client: sb } = await initCloud();
  if (!sb) {
    throw new Error("Supabase is not connected yet. Connect Supabase to sign in.");
  }
  const { data, error } = await sb.auth.signInWithPassword({
    email: email.trim(),
    password,
  });
  if (error) throw error;
  return normalizeUser(data?.user || data?.session?.user || null);
}

export async function signOutUser() {
  if (!client) return;
  await client.auth.signOut();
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

export async function ensureUserProfile(user, state) {
  if (!client || !user?.uid) return null;
  const now = new Date().toISOString();
  const allowedModes = ["clean", "raw", "message", "list"];
  const quickMode = allowedModes.includes(state.quickMode) ? state.quickMode : "clean";
  const stats = buildSafeStats(state);

  const { data: existing } = await client
    .from("profiles")
    .select("*")
    .eq("id", user.uid)
    .maybeSingle();

  const row = {
    id: user.uid,
    email: String(user.email || existing?.email || "").slice(0, 254),
    display_name: String(user.displayName || existing?.display_name || "").slice(0, 120),
    photo_url: String(user.photoURL || existing?.photo_url || "").slice(0, 1024),
    language: String(state.model === "auto" ? "auto" : state.lang || "en").slice(0, 32),
    quick_mode: quickMode,
    stats,
    legal_accepted: true,
    legal_accepted_at: existing?.legal_accepted_at || now,
    legal_version: LEGAL_VERSION,
    updated_at: now,
  };

  const { data, error } = await client
    .from("profiles")
    .upsert(row, { onConflict: "id" })
    .select()
    .single();
  if (error) throw error;

  return {
    uid: data.id,
    email: data.email || user.email || "",
    displayName: data.display_name || user.displayName || "",
    photoURL: data.photo_url || user.photoURL || "",
    stats: data.stats || stats,
  };
}

export async function syncProfileToCloud(user, state) {
  if (!client || !user?.uid) return null;
  return ensureUserProfile(user, state);
}

export async function syncNoteToCloud(user, note) {
  if (!client || !user?.uid || !note?.id) return;
  const row = {
    id: String(note.id).slice(0, 128),
    user_id: user.uid,
    ts: Number(note.ts || Date.now()),
    app_id: String(note.appId || "docs").slice(0, 40),
    mode: String(note.mode || "clean").slice(0, 40),
    lang: String(note.lang || "en").slice(0, 32),
    raw: String(note.raw || "").slice(0, 50000),
    cleaned: String(note.cleaned || note.raw || "").slice(0, 50000),
    fillers_removed: Math.max(0, Number(note.fillersRemoved || 0)),
    corrections: Math.max(0, Number(note.corrections || 0)),
    dictionary_hits: Math.max(0, Number(note.dictionaryHits || 0)),
    snippets_expanded: Array.isArray(note.snippetsExpanded)
      ? note.snippetsExpanded.slice(0, 100).map((s) => String(s).slice(0, 200))
      : [],
    is_sample: Boolean(note.isSample),
    updated_at: new Date().toISOString(),
  };
  const { error } = await client.from("notes").upsert(row, { onConflict: "id" });
  if (error) throw error;
}

export async function deleteNoteFromCloud(user, noteId) {
  if (!client || !user?.uid || !noteId) return;
  await client.from("notes").delete().eq("user_id", user.uid).eq("id", String(noteId).slice(0, 128));
}

export async function fetchNotesFromCloud(user) {
  if (!client || !user?.uid) return [];
  const { data, error } = await client
    .from("notes")
    .select("*")
    .eq("user_id", user.uid)
    .order("ts", { ascending: false })
    .limit(100);
  if (error || !Array.isArray(data)) return [];
  return data.map((r) => ({
    id: r.id,
    ts: Number(r.ts || Date.now()),
    appId: r.app_id || "docs",
    mode: r.mode || "clean",
    lang: r.lang || "en",
    raw: r.raw || "",
    cleaned: r.cleaned || r.raw || "",
    fillersRemoved: Number(r.fillers_removed || 0),
    corrections: Number(r.corrections || 0),
    dictionaryHits: Number(r.dictionary_hits || 0),
    snippetsExpanded: Array.isArray(r.snippets_expanded) ? r.snippets_expanded : [],
    isSample: Boolean(r.is_sample),
  }));
}

export async function syncDictionaryWordToCloud(user, entry) {
  if (!client || !user?.uid || !entry?.id || !entry?.term) return;
  const row = {
    id: String(entry.id).slice(0, 128),
    user_id: user.uid,
    term: String(entry.term).trim().slice(0, 120),
    alias: String(entry.alias || "").trim().slice(0, 120),
    enabled: Boolean(entry.enabled !== false),
    updated_at: new Date().toISOString(),
  };
  await client.from("dictionary").upsert(row, { onConflict: "id" });
}

export async function deleteDictionaryWordFromCloud(user, wordId) {
  if (!client || !user?.uid || !wordId) return;
  await client.from("dictionary").delete().eq("user_id", user.uid).eq("id", String(wordId).slice(0, 128));
}

export async function syncSnippetToCloud(user, snippet) {
  if (!client || !user?.uid || !snippet?.id || !snippet?.trigger) return;
  const row = {
    id: String(snippet.id).slice(0, 128),
    user_id: user.uid,
    trigger: String(snippet.trigger).trim().slice(0, 120),
    expansion: String(snippet.expansion || "").slice(0, 2000),
    category: String(snippet.category || "General").slice(0, 40),
    enabled: Boolean(snippet.enabled !== false),
    updated_at: new Date().toISOString(),
  };
  await client.from("snippets").upsert(row, { onConflict: "id" });
}

export async function deleteSnippetFromCloud(user, snippetId) {
  if (!client || !user?.uid || !snippetId) return;
  await client.from("snippets").delete().eq("user_id", user.uid).eq("id", String(snippetId).slice(0, 128));
}

export function friendlyAuthError(err) {
  const msg = String(err?.message || "");
  if (err?.code === "auth/email-confirmation-required") {
    return msg;
  }
  if (/invalid login credentials/i.test(msg)) {
    return "Incorrect email or password. Please try again.";
  }
  if (/user already registered|already been registered/i.test(msg)) {
    return "This email already has an account. Switch to Sign In.";
  }
  if (/password should be at least/i.test(msg)) {
    return "Password must be at least 6 characters long.";
  }
  if (/unable to validate email|invalid email/i.test(msg)) {
    return "Please enter a valid email address.";
  }
  if (/email not confirmed/i.test(msg)) {
    return "Please confirm your email address from your inbox first, then sign in.";
  }
  if (/failed to fetch|network/i.test(msg)) {
    return "Check your internet connection and try again.";
  }
  return msg || "Something went wrong. Please try again.";
}
