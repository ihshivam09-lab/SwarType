// Simple local storage for SwarType (saved notes, daily free minutes, custom words, settings).

const STORAGE_KEY = "swartype.v3";
export const FREE_DAILY_SECONDS = 15 * 60; // 15 free minutes per day
export const FREE_HISTORY_LIMIT = 25;

function todayKey() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

const DEFAULT_STATE = {
  theme: "light", // "light" | "dark"
  textMode: "clean", // "clean" | "raw"
  langMode: "auto", // "auto" | "hi" | "en" | "hinglish" | custom code
  modelIndex: "auto",
  micMode: "tap", // "tap" | "hold"
  autoCopy: true,
  quietBoost: false,
  proActive: false,
  planCurrency: "INR", // "INR" | "USD"
  usageDate: todayKey(),
  usageSeconds: 0,
  offlineBannerDismissed: false,
  dictionary: [
    { id: "d1", term: "SwarType", alias: "swar type", enabled: true },
    { id: "d2", term: "Hinglish", alias: "hinglish", enabled: true },
    { id: "d3", term: "Namaste", alias: "namastey", enabled: true },
  ],
  history: [
    {
      id: "n-seed-1",
      ts: Date.now() - 1000 * 60 * 15,
      mode: "clean",
      lang: "en",
      durationSec: 11,
      raw: "um hey just wanted to remind you that we're meeting tomorrow at 11 AM",
      text: "Hey just wanted to remind you that we're meeting tomorrow at 11 AM.",
    },
    {
      id: "n-seed-2",
      ts: Date.now() - 1000 * 60 * 55,
      mode: "clean",
      lang: "hinglish",
      durationSec: 7,
      raw: "arre yaar main um 6 baje tak ghar pahunch jaunga",
      text: "Main 6 baje tak ghar pahunch jaunga.",
    },
  ],
};

export function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return structuredClone(DEFAULT_STATE);
    const parsed = JSON.parse(raw);
    const merged = {
      ...structuredClone(DEFAULT_STATE),
      ...parsed,
      dictionary: Array.isArray(parsed.dictionary)
        ? parsed.dictionary.filter((d) => !/tiny[\s_-]*asr|whisp?er[\s_-]*flow|wispr|wishpr/i.test(`${d?.term || ""} ${d?.alias || ""}`))
        : structuredClone(DEFAULT_STATE.dictionary),
      history: Array.isArray(parsed.history)
        ? parsed.history.filter((h) => !/tiny[\s_-]*asr|whisp?er[\s_-]*flow|wispr|wishpr/i.test(`${h?.text || ""}`))
        : structuredClone(DEFAULT_STATE.history),
    };
    if (merged.usageDate !== todayKey()) {
      merged.usageDate = todayKey();
      merged.usageSeconds = 0;
    }
    return merged;
  } catch {
    return structuredClone(DEFAULT_STATE);
  }
}

export function saveState(state) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch (err) {
    console.warn("Could not save notes:", err);
  }
}

export function addUsageSeconds(state, seconds) {
  const today = todayKey();
  if (state.usageDate !== today) {
    state.usageDate = today;
    state.usageSeconds = 0;
  }
  state.usageSeconds = Math.max(0, (state.usageSeconds || 0) + Math.max(0, Math.round(seconds)));
  saveState(state);
}

export function getQuotaStatus(state) {
  const today = todayKey();
  const usedSec = state.usageDate === today ? state.usageSeconds || 0 : 0;
  const usedMin = usedSec / 60;
  const limitMin = FREE_DAILY_SECONDS / 60;
  return {
    usedSec,
    usedMin,
    limitMin,
    ratio: state.proActive ? 0 : Math.min(1, usedSec / FREE_DAILY_SECONDS),
    isLimitReached: !state.proActive && usedSec >= FREE_DAILY_SECONDS,
    isNearLimit: !state.proActive && usedSec >= FREE_DAILY_SECONDS * 0.8,
  };
}

export function uid(prefix = "id") {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}
