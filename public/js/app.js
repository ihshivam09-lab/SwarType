import { VoiceEngine } from "./voice-engine.js";
import {
  SAMPLE_UTTERANCES,
  processTranscriptLocal,
  summarizeMeetingLocal,
} from "./flow-pipeline.js";
import { loadState, saveState, uid } from "./store.js";
import {
  isNativeAndroid,
  getNativeStatus,
  requestOverlayPermission,
  openAccessibilitySettings,
  requestBatteryUnrestricted,
  setFloatingBubble,
  setBubbleAlwaysOn,
  setAutoListenOnFocus,
  resetBubblePosition,
  updateBubbleState,
  updateLiveSystemText,
  resetLiveSystemSession,
  autoInsertSystemText,
  bindBubbleListeners,
} from "./native-bridge.js";
import {
  isCloudAvailable,
  initCloud,
  onAuthChange,
  signUpWithEmail,
  signInWithEmail,
  signOutUser,
  ensureUserProfile,
  syncProfileToCloud,
  syncNoteToCloud,
  deleteNoteFromCloud,
  fetchNotesFromCloud,
  syncDictionaryWordToCloud,
  deleteDictionaryWordFromCloud,
  syncSnippetToCloud,
  deleteSnippetFromCloud,
  friendlyAuthError,
} from "./supabase-service.js";

const $ = (id) => document.getElementById(id);
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const state = loadState();
if (!state.quickMode) state.quickMode = "clean"; // clean | raw | message | list

const MODE_LABELS = {
  clean: { label: "Clean", appId: "docs", cleanup: true, tone: true },
  raw: { label: "Raw", appId: "docs", cleanup: false, tone: false },
  message: { label: "Message", appId: "whatsapp", cleanup: true, tone: true },
  list: { label: "List", appId: "notion", cleanup: true, tone: true },
};

const ONBOARD_SLIDES = [
  {
    art: "/assets/mascot-pal.webp",
    title: "Meet your voice pal",
    desc: "Speak naturally, type anywhere offline. Clean text appears in seconds.",
    cta: "Continue",
  },
  {
    art: "/assets/mascot-notes.webp",
    title: "Type faster anywhere",
    desc: "Notes, messages, and quick ideas — neatly organized and ready to copy.",
    cta: "Continue",
  },
  {
    art: "/assets/mascot-ready.webp",
    title: "Ready when you are",
    desc: "Your voice stays private on your device. Tap below to start speaking.",
    cta: "Start speaking",
  },
];

let onboardIndex = 0;
let activeTab = "home";
let activeNoteId = state.notes[0]?.id || null;
let activeSpeaker = state.notes[0]?.speakers?.[0] || "You";
let meetingRecording = false;
let meetingStartTs = 0;
let toastTimer = null;
let waveBars = [];

// ---------- Helpers ----------
function toast(msg) {
  const el = $("toast");
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 2400);
}

function updateGreeting() {
  const now = new Date();
  const h = now.getHours();
  const greet = h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
  $("greetingTitle").textContent = greet;
  $("greetingDate").textContent = now.toLocaleDateString("en-GB", {
    day: "2-digit",
    month: "long",
    year: "numeric",
  });
}

function timeAgo(ts) {
  const mins = Math.max(0, Math.floor((Date.now() - ts) / 60000));
  if (mins < 1) return "Just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return new Date(ts).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

function totalWordsSaved() {
  return state.history.reduce((sum, item) => {
    const t = (item.cleaned || item.raw || "").trim();
    return sum + (t ? t.split(/\s+/).length : 0);
  }, 0);
}

function updateWordBadges() {
  const total = totalWordsSaved();
  $("wordsBadgeCount").textContent = `${total} ${total === 1 ? "word" : "words"}`;
  const val = $("homeTextarea").value.trim();
  const wc = val ? val.split(/\s+/).length : 0;
  $("homeWordCount").textContent = `${wc} ${wc === 1 ? "word" : "words"}`;
  $("saveNoteFromHomeBtn").hidden = wc === 0;
}

function currentLanguageShortLabel() {
  if (state.model === "auto") return "Auto";
  const m = engine.MODELS[Number(state.model)];
  if (!m) return "Auto";
  if (state.lang?.startsWith("hi")) return "Hindi";
  if (state.lang?.startsWith("en")) return "English";
  return engine.langName(state.lang).split(" ")[0];
}

function syncHeroPills() {
  $("heroLangValue").textContent = currentLanguageShortLabel();
  $("heroModeValue").textContent = MODE_LABELS[state.quickMode]?.label || "Clean";
  document.querySelectorAll("#formatPills .format-pill").forEach((b) => {
    b.setAttribute("aria-pressed", String(b.dataset.mode === state.quickMode));
  });
  $("settingsModeSelect").value = state.quickMode;
  document.querySelectorAll("#quickLangRow .lang-chip[data-lang]").forEach((b) => {
    const active =
      (b.dataset.lang === "auto" && state.model === "auto") ||
      (b.dataset.lang === "en" && state.model !== "auto" && state.lang === "en") ||
      (b.dataset.lang === "hi" && state.model !== "auto" && state.lang?.startsWith("hi"));
    b.setAttribute("aria-pressed", String(active));
  });
}

function setStatusUI(text, kind = "ready") {
  $("readyDot").setAttribute("data-state", kind);
  $("homeStatusLine").textContent = text;
  if (kind === "listening") {
    $("heroBubble").textContent = "I am listening… speak naturally!";
    $("speakSubtitle").textContent = "Listening carefully…";
  } else if (kind === "processing") {
    $("heroBubble").textContent = "Cleaning up your words…";
    $("speakSubtitle").textContent = "Finishing up your note…";
  } else if (kind === "loading") {
    $("heroBubble").textContent = "Getting ready for you…";
    $("speakSubtitle").textContent = text;
  } else if (kind === "error") {
    $("heroBubble").textContent = "Oops — tap below to try again.";
    $("speakSubtitle").textContent = "Let's try that again.";
  } else {
    $("heroBubble").textContent = "I am ready to listen! Tap below to speak.";
    $("speakSubtitle").textContent = "Swar is ready to listen!";
  }
}

function showErrorBanner(msg) {
  const banner = $("errorBanner");
  if (!msg) {
    banner.hidden = true;
    return;
  }
  $("errorBannerText").textContent = msg;
  banner.hidden = false;
}

// ---------- Wave Visualizer ----------
function buildWaveBars() {
  const box = $("waveBox");
  box.innerHTML = "";
  waveBars = [];
  for (let i = 0; i < 24; i++) {
    const bar = document.createElement("span");
    bar.className = "wave-bar";
    box.appendChild(bar);
    waveBars.push(bar);
  }
}

function setVoiceLevel(lvl) {
  document.documentElement.style.setProperty("--voice-level", lvl.toFixed(3));
  const mid = (waveBars.length - 1) / 2;
  waveBars.forEach((bar, i) => {
    const falloff = 1 - Math.abs(i - mid) / (mid + 1);
    const wave = 0.72 + Math.sin(Date.now() / 85 + i * 0.6) * 0.28;
    const h = 8 + Math.round(lvl * 46 * falloff * wave);
    bar.style.height = `${Math.max(8, Math.min(54, h))}px`;
  });
}

// ---------- Auth, Legal Pages & Cloud Sync ----------
let currentAuthUser = null;
let currentUserProfile = null;
let activeSignInUid = null;
let authMode = "signin"; // "signin" | "signup"
let pendingGoSpeak = false;
let cloudSyncTimer = null;

function setAuthNotice(msg, isError = false) {
  const el = $("authNotice");
  if (!el) return;
  if (!msg) {
    el.hidden = true;
    el.textContent = "";
    el.classList.remove("error");
    return;
  }
  el.hidden = false;
  el.textContent = msg;
  el.classList.toggle("error", isError);
}

function setAuthMode(mode) {
  authMode = mode === "signup" ? "signup" : "signin";
  const isSignUp = authMode === "signup";
  $("authTabSignIn")?.setAttribute("aria-selected", String(!isSignUp));
  $("authTabSignUp")?.setAttribute("aria-selected", String(isSignUp));
  if ($("authNameWrap")) $("authNameWrap").hidden = !isSignUp;
  if ($("authTitle")) $("authTitle").textContent = isSignUp ? "Create your account" : "Welcome back";
  if ($("authSubtitle")) {
    $("authSubtitle").textContent = isSignUp
      ? "Save your voice notes, language & custom words in the cloud."
      : "Sign in to sync your voice notes & custom words safely.";
  }
  if ($("authSubmitLabel")) $("authSubmitLabel").textContent = isSignUp ? "Continue" : "Sign In";
  if ($("authPasswordInput")) {
    $("authPasswordInput").setAttribute("autocomplete", isSignUp ? "new-password" : "current-password");
  }
  setAuthNotice("");
}

function syncLegalCheckboxUi() {
  const checked = Boolean($("authLegalCheck")?.checked);
  const btn = $("authSubmitBtn");
  if (!btn) return;
  btn.classList.toggle("is-soft-disabled", !checked);
  btn.setAttribute("aria-disabled", String(!checked));
}

function ensureLegalAccepted() {
  if ($("authLegalCheck")?.checked) return true;
  setAuthNotice("Please tick the box to agree to the Terms & Conditions and Privacy Policy first.", true);
  toast("Please agree to Terms & Privacy Policy");
  return false;
}

function hasPersistedAuth() {
  return Boolean(state.hasSignedIn && state.authSession?.uid);
}

function updateAppChromeVisibility() {
  const onboardingOpen = Boolean($("onboardingOverlay") && !$("onboardingOverlay").hidden);
  const authOpen = Boolean($("authOverlay") && !$("authOverlay").hidden);
  const hasSession = Boolean(currentAuthUser || hasPersistedAuth());
  const blocking = onboardingOpen || authOpen || !hasSession;
  if ($("mainAppShell")) $("mainAppShell").hidden = Boolean(blocking);
  if ($("bottomNavBar")) $("bottomNavBar").hidden = Boolean(blocking);
}

function showAuthGate() {
  if ($("authOverlay")) $("authOverlay").hidden = false;
  syncLegalCheckboxUi();
  if (!isCloudAvailable()) {
    setAuthNotice("Connect Supabase to enable Email Sign In / Sign Up and cloud sync.", true);
  }
  updateAppChromeVisibility();
}

function hideAuthGate() {
  if ($("authOverlay")) $("authOverlay").hidden = true;
  updateAppChromeVisibility();
}

async function openLegalPage(kind) {
  const isPrivacy = kind === "privacy";
  const url = isPrivacy ? "/privacy.html" : "/terms.html";
  if ($("legalTitle")) $("legalTitle").textContent = isPrivacy ? "Privacy Policy" : "Terms & Conditions";
  const wrap = $("legalContentWrap");
  if (!wrap) return;
  const loadingCard = document.createElement("div");
  loadingCard.className = "legal-card";
  const loadingP = document.createElement("p");
  loadingP.textContent = "Loading…";
  loadingCard.appendChild(loadingP);
  wrap.replaceChildren(loadingCard);
  if ($("legalOverlay")) $("legalOverlay").hidden = false;
  try {
    const res = await fetch(url);
    const html = await res.text();
    const doc = new DOMParser().parseFromString(html, "text/html");
    const card = doc.querySelector("article.legal-card");
    if (card) {
      // Strip any script/event-handler attributes before adopting into the live document
      card.querySelectorAll("script, iframe, object, embed").forEach((n) => n.remove());
      card.querySelectorAll("*").forEach((el) => {
        for (const attr of [...el.attributes]) {
          if (/^on/i.test(attr.name) || (attr.name === "href" && /^javascript:/i.test(attr.value.trim()))) {
            el.removeAttribute(attr.name);
          }
        }
      });
      card.querySelector("button.cta-btn")?.remove();
      wrap.replaceChildren(document.importNode(card, true));
    } else {
      window.location.href = url;
    }
  } catch {
    const errCard = document.createElement("div");
    errCard.className = "legal-card";
    const p = document.createElement("p");
    p.textContent = "Could not load document. ";
    const a = document.createElement("a");
    a.href = url;
    a.className = "auth-legal-link";
    a.textContent = "Open page directly";
    p.appendChild(a);
    errCard.appendChild(p);
    wrap.replaceChildren(errCard);
  }
}

function closeLegalPage() {
  if ($("legalOverlay")) $("legalOverlay").hidden = true;
}

function updateAccountCard() {
  const nameEl = $("accountName");
  const emailEl = $("accountEmail");
  const avatarEl = $("accountAvatar");
  const badgeEl = $("cloudSyncBadge");
  const signOutBtn = $("signOutBtn");
  const syncBtn = $("syncNowBtn");
  if (!nameEl || !emailEl || !avatarEl || !badgeEl) return;

  const activeUser = currentAuthUser || (hasPersistedAuth() ? state.authSession : null);
  if (!activeUser) {
    nameEl.textContent = "Not signed in";
    emailEl.textContent = isCloudAvailable()
      ? "Sign in to sync your notes across devices"
      : "Supabase setup pending";
    avatarEl.textContent = "S";
    badgeEl.textContent = "Offline only";
    badgeEl.classList.remove("ok");
    if (signOutBtn) signOutBtn.textContent = "Sign In";
    if (syncBtn) syncBtn.disabled = true;
    return;
  }

  const merged = currentUserProfile || {};
  const displayName =
    activeUser.displayName ||
    merged.displayName ||
    activeUser.email?.split("@")[0] ||
    "Swar User";
  const email = activeUser.email || merged.email || "";
  const photoURL = activeUser.photoURL || merged.photoURL || "";
  const shortUid = activeUser.uid ? `${String(activeUser.uid).slice(0, 8)}…` : "";
  nameEl.textContent = displayName;
  emailEl.textContent = email;
  emailEl.title = activeUser.uid ? `User ID: ${activeUser.uid}` : "";
  if (photoURL && /^https:\/\//i.test(photoURL)) {
    const img = document.createElement("img");
    img.src = photoURL;
    img.alt = displayName;
    img.crossOrigin = "anonymous";
    img.referrerPolicy = "no-referrer";
    img.addEventListener("error", () => {
      avatarEl.textContent = displayName.charAt(0).toUpperCase();
    });
    avatarEl.replaceChildren(img);
  } else {
    avatarEl.textContent = displayName.charAt(0).toUpperCase();
  }
  badgeEl.textContent = currentAuthUser
    ? (shortUid ? `Synced · ID ${shortUid}` : "Synced with Supabase")
    : (shortUid ? `Signed in · ID ${shortUid}` : "Signed in");
  badgeEl.classList.add("ok");
  if (signOutBtn) signOutBtn.textContent = "Sign out";
  if (syncBtn) syncBtn.disabled = !currentAuthUser;
}

function scheduleCloudProfileSync() {
  if (!currentAuthUser || !isCloudAvailable()) return;
  clearTimeout(cloudSyncTimer);
  cloudSyncTimer = setTimeout(() => {
    syncProfileToCloud(currentAuthUser, state).catch(() => {});
  }, 1200);
}

function saveAuthSessionSnapshot(user, profile = null) {
  if (!user?.uid) return;
  const merged = profile || {};
  state.onboardingSeen = true;
  state.hasSignedIn = true;
  state.authSession = {
    uid: String(user.uid),
    email: String(user.email || merged.email || "").slice(0, 254),
    displayName: String(user.displayName || merged.displayName || "").slice(0, 120),
    photoURL: String(user.photoURL || merged.photoURL || "").slice(0, 1024),
    signedInAt: state.authSession?.uid === user.uid ? (state.authSession.signedInAt || Date.now()) : Date.now(),
  };
  saveState(state);
}

async function handleSignedIn(user) {
  if (!user) return;
  if (activeSignInUid === user.uid) return;
  activeSignInUid = user.uid;
  currentAuthUser = user;
  saveAuthSessionSnapshot(user, currentUserProfile);
  hideAuthGate();
  updateAccountCard();
  if (pendingGoSpeak) {
    pendingGoSpeak = false;
    switchTab("speak");
  }
  try {
    const profile = await ensureUserProfile(user, state);
    if (profile) {
      currentUserProfile = profile;
      saveAuthSessionSnapshot(user, profile);
      updateAccountCard();
    }
    if (profile?.dictionary?.length && !state.dictionary?.length) {
      state.dictionary = profile.dictionary;
      saveState(state);
      renderWordsAndShortcuts();
    }
    const cloudNotes = await fetchNotesFromCloud(user);
    if (cloudNotes.length) {
      const seen = new Set((state.history || []).map((h) => h.id));
      let added = 0;
      for (const cn of cloudNotes) {
        if (cn?.id && !seen.has(cn.id)) {
          state.history.push(cn);
          seen.add(cn.id);
          added++;
        }
      }
      if (added) {
        state.history.sort((a, b) => (b.ts || 0) - (a.ts || 0));
        if (state.history.length > 200) state.history.length = 200;
        saveState(state);
        renderNotes();
        updateWordBadges();
      }
    }
    // Push any local notes created before signup (non-blocking)
    for (const note of (state.history || []).slice(0, 20)) {
      if (!note.isSample) {
        syncNoteToCloud(user, note).catch(() => {});
      }
    }
  } catch (err) {
    const badgeEl = $("cloudSyncBadge");
    if (badgeEl) {
      badgeEl.textContent = "Sync paused · Retry later";
      badgeEl.classList.remove("ok");
    }
    void err;
  } finally {
    if (activeSignInUid === user.uid) activeSignInUid = null;
  }
}

// ---------- Onboarding ----------
function renderOnboardSlide() {
  const slide = ONBOARD_SLIDES[onboardIndex];
  const isLast = onboardIndex === ONBOARD_SLIDES.length - 1;
  const isAuthed = Boolean(currentAuthUser || hasPersistedAuth());
  $("onboardArt").src = slide.art;
  $("onboardTitle").textContent = slide.title;
  $("onboardDesc").textContent = slide.desc;
  $("onboardNextLabel").textContent = isLast && !isAuthed ? "Continue to Sign In" : slide.cta;
  $("onboardProgressFill").style.width = `${((onboardIndex + 1) / ONBOARD_SLIDES.length) * 100}%`;
  $("onboardBackBtn").style.visibility = onboardIndex === 0 ? "hidden" : "visible";
  $("onboardSkipBtn").hidden = isLast;
}

function openOnboarding() {
  onboardIndex = 0;
  renderOnboardSlide();
  $("onboardingOverlay").hidden = false;
  if ($("authOverlay")) $("authOverlay").hidden = true;
  updateAppChromeVisibility();
}

function closeOnboarding(goSpeak = false) {
  state.onboardingSeen = true;
  saveState(state);
  $("onboardingOverlay").hidden = true;
  if (!currentAuthUser && !hasPersistedAuth()) {
    pendingGoSpeak = Boolean(goSpeak);
    showAuthGate();
  } else {
    updateAppChromeVisibility();
    if (goSpeak) switchTab("speak");
  }
}

// ---------- Navigation ----------
function switchTab(tab) {
  activeTab = tab;
  ["home", "speak", "notes", "settings"].forEach((id) => {
    const el = $(`screen-${id}`);
    const btn = $(`nav-${id}`);
    const on = id === tab;
    el.hidden = !on;
    btn.setAttribute("aria-selected", String(on));
  });
  window.scrollTo({ top: 0, behavior: "instant" });
}

function switchNotesSub(sub) {
  ["history", "meetings", "words"].forEach((id) => {
    $(`sub-${id}`).hidden = id !== sub;
    document.querySelector(`.sub-tab[data-sub="${id}"]`)?.setAttribute("aria-selected", String(id === sub));
  });
}

// ---------- Live System Typing State (Android auto-listen) ----------
let autoFocusActive = false;
let livePushTimer = null;
let lastLiveText = "";

function clearLivePushTimer() {
  if (livePushTimer) {
    clearTimeout(livePushTimer);
    livePushTimer = null;
  }
}

function scheduleLiveSystemPush(text) {
  if (!isNativeAndroid() || meetingRecording || !text) return;
  if (text === lastLiveText) return;
  lastLiveText = text;
  clearLivePushTimer();
  livePushTimer = setTimeout(() => {
    livePushTimer = null;
    if (engine.recording && lastLiveText) {
      updateLiveSystemText(lastLiveText, false);
    }
  }, 150);
}

// ---------- Offline Voice Engine (existing engine kept intact) ----------
const engine = new VoiceEngine({
  onStatus: (msg, kind) => setStatusUI(msg, kind),
  onInitError: (msg) => showErrorBanner(msg),
  onReady: () => {
    showErrorBanner(null);
    setStatusUI("Offline voice • Ready", "ready");
    syncHeroPills();
    renderLanguagePacks();
    $("settingsStatusFooter").textContent = "Offline voice is ready. Your audio stays private on your device.";
  },
  onDownload: (dl) => {
    if (!dl) {
      clearTimeout(hideDownloadTimer);
      activeDownloads.clear();
      updateCtaDownloadState(null);
      renderLanguagePacks();
      return;
    }
    clearTimeout(hideDownloadTimer);
    const pct =
      typeof dl.pct === "number"
        ? Math.max(0, Math.min(100, Math.round(dl.pct)))
        : dl.total
          ? Math.max(0, Math.min(100, Math.round((dl.loaded / dl.total) * 100)))
          : 0;
    const shortName = String(dl.name || "Language").split(",")[0];
    const mbDone = (Math.max(0, dl.loaded || 0) / 1e6).toFixed(1);
    const mbTotal = (Math.max(dl.total || 0, dl.loaded || 0) / 1e6).toFixed(1);
    const isInit = dl.stage === "initializing";
    activeDownloads.set(dl.file, { ...dl, pct, mbDone, mbTotal, isInit });

    updateCtaDownloadState({ shortName, pct, mbDone, mbTotal, isInit, isDone: false });
    updateInlinePackProgress(dl.file, { pct, mbDone, mbTotal, isInit, isDone: false });
  },
  onModelLoaded: (file) => {
    const prev = activeDownloads.get(file);
    const shortName = prev?.name ? String(prev.name).split(",")[0] : "Language";
    updateCtaDownloadState({ shortName, pct: 100, mbDone: prev?.mbTotal || "", mbTotal: prev?.mbTotal || "", isInit: false, isDone: true });
    updateInlinePackProgress(file, { pct: 100, mbDone: prev?.mbTotal || "", mbTotal: prev?.mbTotal || "", isInit: false, isDone: true });
    toast(`${shortName} ready for offline use`);
    clearTimeout(hideDownloadTimer);
    hideDownloadTimer = setTimeout(() => {
      activeDownloads.delete(file);
      if (activeDownloads.size === 0) {
        updateCtaDownloadState(null);
      }
      renderLanguagePacks();
    }, 900);
  },
  onAudioLevel: (lvl) => setVoiceLevel(lvl),
  onRecordingState: (isRec) => {
    $("homeHeroCard").classList.toggle("is-listening", isRec);
    $("homeNotepadCard").classList.toggle("is-listening", isRec);
    $("speakStage").classList.toggle("is-listening", isRec);

    $("homeStartBtn").classList.toggle("is-listening", isRec);
    $("homeStartLabel").textContent = isRec ? "Stop & Copy" : "Start speaking";
    $("speakActionBtn").classList.toggle("is-listening", isRec);
    $("speakActionLabel").textContent = isRec ? "Stop & Copy" : "Start speaking";
    $("speakCancelBtn").hidden = !isRec;
    $("homeLivePreview").hidden = !isRec;

    if (meetingRecording || isRec) {
      $("meetingRecordBtn").textContent = meetingRecording ? "Stop" : "Record";
    }
    if (!isRec) {
      $("homeLivePreview").textContent = "";
      setVoiceLevel(0);
      clearLivePushTimer();
    }
    updateBubbleState(isRec, isRec ? "I am listening…" : "Speak");
  },
  onTranscriptUpdate: ({ frozenText, openText, tailText }) => {
    const live = [frozenText, openText, tailText].filter(Boolean).join(" ").trim();
    if (!live) return;
    $("homeLivePreview").textContent = live;
    const st = $("speakTranscript");
    st.textContent = live;
    st.classList.remove("has-final");
    scheduleLiveSystemPush(live);
  },
  onLanguageSwitch: (lang) => {
    syncHeroPills();
    toast(`Switched to ${engine.langName(lang).split(" ")[0]}`);
  },
  onStopped: async ({ text, lang }) => {
    clearLivePushTimer();
    const hadLive = Boolean(lastLiveText);
    lastLiveText = "";
    autoFocusActive = false;
    if (meetingRecording) {
      meetingRecording = false;
      $("meetingRecordBtn").textContent = "Record";
      if (text?.trim()) addMeetingSegment(text, lang);
      setStatusUI("Offline voice • Ready", "ready");
      return;
    }
    if (text?.trim()) {
      await commitUtterance(text, lang, state.quickMode, false, hadLive);
    } else {
      if (isNativeAndroid()) resetLiveSystemSession();
      setStatusUI("Offline voice • Ready", "ready");
    }
  },
  onFileProgress: (done) => {
    setStatusUI(`Converting audio… ${Math.round(done * 100)}%`, "processing");
  },
  onFileDone: async ({ text, lang }) => {
    if (text?.trim()) {
      await commitUtterance(text, lang, state.quickMode, false);
      switchTab("home");
    }
    setStatusUI("Offline voice • Ready", "ready");
  },
  onError: (err) => {
    clearLivePushTimer();
    lastLiveText = "";
    autoFocusActive = false;
    if (isNativeAndroid()) resetLiveSystemSession();
    toast(err || "Could not start microphone");
    setStatusUI("Tap below to try again", "error");
    meetingRecording = false;
    $("meetingRecordBtn").textContent = "Record";
  },
});

// ---------- Commit & Format Text ----------
function formatWithMode(rawText, mode = state.quickMode) {
  const cfg = MODE_LABELS[mode] || MODE_LABELS.clean;
  return processTranscriptLocal(rawText, {
    appId: cfg.appId,
    dictionary: state.dictionary,
    snippets: state.snippets,
    autoCleanup: cfg.cleanup,
    toneAdapt: cfg.tone,
  });
}

async function commitUtterance(rawText, lang = "en", mode = state.quickMode, isSample = false, wasStreamingLive = false) {
  const res = formatWithMode(rawText, mode);
  const out = res.cleaned || rawText.trim();

  // Put in Home notepad
  const ta = $("homeTextarea");
  if (ta.value.trim()) {
    ta.value = `${ta.value.trimEnd()}\n\n${out}`;
  } else {
    ta.value = out;
  }

  // Update Speak screen readout
  const st = $("speakTranscript");
  st.textContent = out;
  st.classList.add("has-final");

  // Save to history
  const newNote = {
    id: uid("h"),
    ts: Date.now(),
    appId: MODE_LABELS[mode]?.appId || "docs",
    mode,
    lang: lang || "en",
    raw: rawText.trim(),
    cleaned: out,
    fillersRemoved: res.stats.fillersRemoved,
    corrections: res.stats.corrections,
    dictionaryHits: res.stats.dictionaryHits,
    snippetsExpanded: res.stats.snippetsExpanded,
    isSample,
  };
  state.history.unshift(newNote);
  if (state.history.length > 200) state.history.length = 200;
  saveState(state);
  if (currentAuthUser && !isSample) {
    syncNoteToCloud(currentAuthUser, newNote).catch(() => {});
    scheduleCloudProfileSync();
  }

  // Copy & auto-paste on Android
  if (state.autoCopy && navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(out).catch(() => {});
  }
  if (isNativeAndroid()) {
    const ins = wasStreamingLive ? await updateLiveSystemText(out, true) : await autoInsertSystemText(out);
    if (ins?.inserted) toast("Typed & copied");
    else toast("Copied! Ready to paste");
  } else {
    toast(state.autoCopy ? "Copied! Ready to paste" : "Saved to notepad");
  }

  updateWordBadges();
  renderNotes();
  setStatusUI("Offline voice • Ready", "ready");
}

async function toggleListening(forMeeting = false) {
  if (engine.recording) {
    engine.stopRecording();
    return;
  }
  meetingRecording = forMeeting;
  if (forMeeting) {
    meetingStartTs = Date.now();
    $("meetingRecordBtn").textContent = "Stop";
  }
  try {
    engine.whisperMode = state.whisperMode;
    engine.whisperGain = state.whisperGain;
    engine.rawMic = state.rawMic;
    await engine.startRecording({ modelIndex: state.model, lang: state.lang });
  } catch (err) {
    meetingRecording = false;
    $("meetingRecordBtn").textContent = "Record";
    toast(err?.message || "Please allow microphone access");
    setStatusUI("Tap below to try again", "error");
  }
}

function setQuickLanguage(langKey) {
  if (langKey === "auto") {
    state.model = "auto";
  } else {
    const idx = engine.MODEL_OF?.[langKey];
    if (idx !== undefined && idx >= 0) {
      state.model = String(idx);
      state.lang = langKey;
    } else {
      state.model = "auto";
    }
  }
  engine.selectedModel = state.model;
  engine.selectedLang = state.lang;
  saveState(state);
  syncHeroPills();
  toast(`Language: ${currentLanguageShortLabel()}`);
}

// ---------- Render Notes ----------
function noteCardHTML(item) {
  const modeLabel = MODE_LABELS[item.mode]?.label || (item.appId === "whatsapp" ? "Message" : item.appId === "notion" ? "List" : "Clean");
  const langLabel = (item.lang || "en").toUpperCase();
  return `
    <article class="note-card">
      <div class="note-card-main">
        <div class="note-meta">
          <span class="mode-badge">${esc(modeLabel)}</span>
          <span class="time-label">${esc(langLabel)} · ${esc(timeAgo(item.ts))}</span>
        </div>
        <p class="note-text">${esc(item.cleaned || item.raw)}</p>
      </div>
      <div class="note-card-actions">
        <button type="button" class="icon-chip" data-copy-note="${esc(item.id)}" aria-label="Copy note">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
        </button>
        <button type="button" class="icon-chip del" data-del-note="${esc(item.id)}" aria-label="Delete note">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/></svg>
        </button>
      </div>
    </article>
  `;
}

function bindNoteCardActions(container) {
  container.querySelectorAll("[data-copy-note]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const item = state.history.find((h) => h.id === btn.dataset.copyNote);
      if (item) {
        navigator.clipboard?.writeText(item.cleaned || item.raw).then(() => toast("Copied note"));
      }
    });
  });
  container.querySelectorAll("[data-del-note]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const delId = btn.dataset.delNote;
      state.history = state.history.filter((h) => h.id !== delId);
      saveState(state);
      if (currentAuthUser) {
        deleteNoteFromCloud(currentAuthUser, delId).catch(() => {});
        scheduleCloudProfileSync();
      }
      renderNotes();
      updateWordBadges();
      toast("Note removed");
    });
  });
}

function renderNotes() {
  const todayEl = $("todayNotesList");
  const recent = state.history.slice(0, 3);
  if (!recent.length) {
    todayEl.innerHTML = `<div class="empty-state">No notes yet. Tap <strong>Start speaking</strong> to create your first note!</div>`;
  } else {
    todayEl.innerHTML = recent.map(noteCardHTML).join("");
    bindNoteCardActions(todayEl);
  }

  const q = $("notesSearch").value.trim().toLowerCase();
  const filtered = state.history.filter((h) =>
    !q ? true : `${h.cleaned} ${h.raw} ${h.lang} ${h.mode || ""}`.toLowerCase().includes(q)
  );
  const allEl = $("allNotesList");
  if (!filtered.length) {
    allEl.innerHTML = `<div class="empty-state">No matching notes found.</div>`;
  } else {
    allEl.innerHTML = filtered.map(noteCardHTML).join("");
    bindNoteCardActions(allEl);
  }
}

// ---------- Meetings ----------
function getActiveNote() {
  return state.notes.find((n) => n.id === activeNoteId) || state.notes[0] || null;
}

function addMeetingSegment(rawText, lang) {
  let note = getActiveNote();
  if (!note) {
    note = {
      id: uid("note"),
      title: `Meeting — ${new Date().toLocaleDateString()}`,
      createdAt: Date.now(),
      lang: lang || "en",
      speakers: ["You", "Guest"],
      segments: [],
      summary: null,
    };
    state.notes.unshift(note);
    activeNoteId = note.id;
  }
  const sec = meetingStartTs ? Math.round((Date.now() - meetingStartTs) / 1000) : note.segments.length * 15;
  const label = `${String(Math.floor(sec / 60)).padStart(2, "0")}:${String(sec % 60).padStart(2, "0")}`;
  const cleaned = formatWithMode(rawText, "clean").cleaned;
  note.segments.push({ id: uid("seg"), speaker: activeSpeaker, time: sec, timeLabel: label, text: cleaned });
  saveState(state);
  renderMeeting();
}

function renderMeeting() {
  const note = getActiveNote();
  if (!note) return;
  $("meetingTitleInput").value = note.title;
  $("meetingSpeakers").innerHTML = note.speakers
    .map(
      (sp) => `<button type="button" class="lang-chip" data-sp="${esc(sp)}" aria-pressed="${sp === activeSpeaker}">${esc(sp)}</button>`
    )
    .join("");
  $("meetingSpeakers").querySelectorAll("[data-sp]").forEach((btn) => {
    btn.addEventListener("click", () => {
      activeSpeaker = btn.dataset.sp;
      renderMeeting();
    });
  });

  const sumBox = $("meetingSummaryBox");
  if (!note.summary) {
    sumBox.hidden = true;
  } else {
    sumBox.hidden = false;
    sumBox.innerHTML = `<strong>Quick summary</strong><span>${esc(note.summary.overview)}</span>`;
  }

  const list = $("meetingSegments");
  if (!note.segments.length) {
    list.innerHTML = `<div class="empty-state">Tap <strong>Record</strong> to add spoken meeting turns.</div>`;
  } else {
    list.innerHTML = note.segments
      .map(
        (s) => `<div class="note-card">
          <div class="note-card-main">
            <div class="note-meta">
              <span class="mode-badge">${esc(s.speaker)}</span>
              <span class="time-label">${esc(s.timeLabel)}</span>
            </div>
            <p class="note-text">${esc(s.text)}</p>
          </div>
        </div>`
      )
      .join("");
  }
}

// ---------- Words & Shortcuts ----------
function renderWordsAndShortcuts() {
  $("dictItems").innerHTML = state.dictionary.length
    ? state.dictionary
        .map(
          (d) => `<div class="setting-row">
            <div class="setting-text">
              <strong>${esc(d.term)}</strong>
              <small>${d.alias ? `Replaces "${esc(d.alias)}"` : "Always keep this spelling"}</small>
            </div>
            <button type="button" class="icon-chip del" data-dict-del="${esc(d.id)}" aria-label="Remove word">✕</button>
          </div>`
        )
        .join("")
    : `<div class="empty-state">No custom words yet.</div>`;

  $("dictItems").querySelectorAll("[data-dict-del]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const delId = btn.dataset.dictDel;
      state.dictionary = state.dictionary.filter((x) => x.id !== delId);
      saveState(state);
      renderWordsAndShortcuts();
      if (currentAuthUser && isCloudAvailable()) {
        deleteDictionaryWordFromCloud(currentAuthUser, delId).catch(() => {});
        scheduleCloudProfileSync();
      }
    });
  });

  $("snipItems").innerHTML = state.snippets.length
    ? state.snippets
        .map(
          (s) => `<div class="setting-row">
            <div class="setting-text">
              <strong>"${esc(s.trigger)}"</strong>
              <small>${esc(s.expansion)}</small>
            </div>
            <button type="button" class="icon-chip del" data-snip-del="${esc(s.id)}" aria-label="Remove shortcut">✕</button>
          </div>`
        )
        .join("")
    : `<div class="empty-state">No voice shortcuts yet.</div>`;

  $("snipItems").querySelectorAll("[data-snip-del]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const delId = btn.dataset.snipDel;
      state.snippets = state.snippets.filter((x) => x.id !== delId);
      saveState(state);
      renderWordsAndShortcuts();
      if (currentAuthUser && isCloudAvailable()) {
        deleteSnippetFromCloud(currentAuthUser, delId).catch(() => {});
        scheduleCloudProfileSync();
      }
    });
  });
}

// ---------- Languages ----------
const activeDownloads = new Map();
let hideDownloadTimer = null;

function updateCtaDownloadState(info) {
  const buttons = [
    { btn: $("homeStartBtn"), label: $("homeStartLabel") },
    { btn: $("speakActionBtn"), label: $("speakActionLabel") },
  ];
  const helper = $("homeStatusLine");

  if (!info) {
    for (const { btn, label } of buttons) {
      if (!btn) continue;
      btn.classList.remove("is-downloading", "is-download-done");
      btn.style.removeProperty("--dl-pct");
      btn.disabled = false;
      if (label) {
        label.textContent = engine.recording ? "Stop & Copy" : "Start speaking";
      }
    }
    if (helper && !engine.recording) {
      helper.textContent = "Offline voice • Ready";
    }
    return;
  }

  const { shortName, pct, mbDone, mbTotal, isInit, isDone } = info;
  const displayPct = isDone ? 100 : Math.max(0, Math.min(99, Math.round(pct || 0)));
  const fillPct = isDone ? 100 : Math.max(2, displayPct);
  const text = isDone
    ? `${shortName} ready ✓`
    : isInit
      ? `Finishing ${shortName}… ${displayPct}%`
      : `Downloading ${shortName} · ${displayPct}%`;

  for (const { btn, label } of buttons) {
    if (!btn) continue;
    btn.classList.toggle("is-downloading", !isDone);
    btn.classList.toggle("is-download-done", Boolean(isDone));
    btn.style.setProperty("--dl-pct", `${fillPct}%`);
    btn.disabled = !isDone;
    if (label) label.textContent = text;
  }
  if (helper) {
    helper.textContent = isDone
      ? "Saved offline • Tap to speak"
      : isInit
        ? "Preparing for offline voice…"
        : `${mbDone} / ${mbTotal} MB · Saving for offline use`;
  }
}

function updateInlinePackProgress(file, { pct, mbDone, mbTotal, isInit, isDone }) {
  const card = document.querySelector(`.pack-card[data-pack-file="${CSS.escape(file)}"]`);
  if (!card) return;
  card.classList.toggle("is-downloading", !isDone);
  card.classList.toggle("is-done", Boolean(isDone));

  let wrap = card.querySelector(".pack-progress-wrap");
  if (!wrap) {
    wrap = document.createElement("div");
    wrap.className = "pack-progress-wrap";
    wrap.innerHTML = `<div class="pack-progress-meta"><span class="pp-label"></span><span class="pp-pct"></span></div><div class="pack-progress-track"><div class="pack-progress-fill"></div></div>`;
    card.appendChild(wrap);
  }
  const labelEl = wrap.querySelector(".pp-label");
  const pctEl = wrap.querySelector(".pp-pct");
  const fillEl = wrap.querySelector(".pack-progress-fill");
  if (labelEl) {
    labelEl.textContent = isDone
      ? "Ready offline"
      : isInit
        ? "Finishing setup…"
        : `${mbDone} / ${mbTotal} MB`;
  }
  if (pctEl) pctEl.textContent = isDone ? "100% ✓" : `${pct}%`;
  if (fillEl) fillEl.style.width = `${isDone ? 100 : Math.max(4, pct)}%`;

  const saveBtn = card.querySelector("[data-save-pack]");
  if (saveBtn) {
    saveBtn.disabled = true;
    saveBtn.textContent = isDone ? "Saved" : isInit ? "Finishing…" : `${pct}%`;
  }
}

function renderLanguagePacks() {
  const el = $("langPackList");
  if (!engine.MODELS.length) {
    el.innerHTML = `<div class="empty-state">Loading languages…</div>`;
    return;
  }
  const q = $("langSearch").value.trim().toLowerCase();
  const items = engine.MODELS.map((m, idx) => ({ m, idx })).filter(({ m }) => {
    if (!q) return true;
    return `${m.name} ${m.langs.join(" ")}`.toLowerCase().includes(q);
  });
  el.innerHTML = items.length
    ? items
        .map(({ m, idx }) => {
          const loaded = Boolean(engine.loaded[m.file]);
          const dl = activeDownloads.get(m.file);
          const cls = dl ? "pack-card is-downloading" : "pack-card";
          const btnLabel = dl ? (dl.isInit ? "Finishing…" : `${dl.pct}%`) : "Save";
          const progressHTML = dl
            ? `<div class="pack-progress-wrap">
                <div class="pack-progress-meta">
                  <span class="pp-label">${dl.isInit ? "Finishing setup…" : `${dl.mbDone} / ${dl.mbTotal} MB`}</span>
                  <span class="pp-pct">${dl.pct}%</span>
                </div>
                <div class="pack-progress-track">
                  <div class="pack-progress-fill" style="width:${Math.max(4, dl.pct)}%"></div>
                </div>
              </div>`
            : "";
          return `<div class="${cls}" data-pack-file="${esc(m.file)}">
            <strong>${esc(m.name)}</strong>
            <div class="pack-card-foot">
              <span>${loaded ? "Saved offline" : `${m.mb} MB`}</span>
              <div class="row-inline">
                <button type="button" class="soft-btn" data-use-pack="${idx}" style="padding:6px 11px;font-size:12px">Use</button>
                ${loaded ? "" : `<button type="button" class="white-btn" data-save-pack="${idx}" ${dl ? "disabled" : ""} style="padding:6px 11px;font-size:12px">${btnLabel}</button>`}
              </div>
            </div>
            ${progressHTML}
          </div>`;
        })
        .join("")
    : `<div class="empty-state">No languages match "${esc(q)}".</div>`;

  el.querySelectorAll("[data-use-pack]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const idx = Number(btn.dataset.usePack);
      const m = engine.MODELS[idx];
      state.model = String(idx);
      state.lang = m.langs[0];
      engine.selectedModel = state.model;
      engine.selectedLang = state.lang;
      saveState(state);
      syncHeroPills();
      toast(`Using ${m.name.split(",")[0]}`);
      switchTab("speak");
    });
  });

  el.querySelectorAll("[data-save-pack]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const idx = Number(btn.dataset.savePack);
      const m = engine.MODELS[idx];
      btn.disabled = true;
      btn.textContent = "0%";
      if (m) {
        updateInlinePackProgress(m.file, {
          pct: 0,
          mbDone: "0.0",
          mbTotal: String(m.mb || "0"),
          isInit: false,
          isDone: false,
        });
      }
      await engine.getModel(idx);
    });
  });
}

// ---------- Native Android Permission Card ----------
async function refreshNativeCard() {
  const status = await getNativeStatus();
  const alwaysBadge = $("alwaysOnBadge");
  const overlayBadge = $("overlayPermBadge");
  const accessBadge = $("accessPermBadge");
  const autoListenBadge = $("autoListenBadge");
  const batteryBadge = $("batteryBadge");
  const batteryBtn = $("btnBatteryKeepAlive");
  const enableAllBtn = $("btnEnableAllApps");
  const resetBtn = $("resetBubblePosBtn");

  if (!status.available) {
    if (alwaysBadge) {
      alwaysBadge.textContent = "Available in Android app";
      alwaysBadge.classList.remove("ok");
    }
    overlayBadge.textContent = "Available in Android app";
    overlayBadge.classList.remove("ok");
    accessBadge.textContent = "Clipboard ready on web";
    accessBadge.classList.add("ok");
    if (autoListenBadge) {
      autoListenBadge.textContent = "Available in Android app";
      autoListenBadge.classList.remove("ok");
    }
    if (batteryBadge) {
      batteryBadge.textContent = "Android app feature";
      batteryBadge.classList.remove("ok");
    }
    if (batteryBtn) batteryBtn.disabled = true;
    if (enableAllBtn) enableAllBtn.textContent = "Android app feature";
    if (resetBtn) resetBtn.disabled = true;
    if ($("toggleBubbleAlwaysOn")) $("toggleBubbleAlwaysOn").checked = false;
    if ($("toggleAutoListenFocus")) $("toggleAutoListenFocus").checked = false;
    $("toggleOverlayPerm").checked = false;
    $("toggleAccessPerm").checked = state.autoCopy;
    return;
  }

  const allReady = Boolean(status.overlayGranted && status.alwaysOn);
  if (alwaysBadge) {
    if (status.alwaysOn && status.overlayGranted) {
      alwaysBadge.textContent = "Always on · All apps & home screen";
      alwaysBadge.classList.add("ok");
    } else if (status.alwaysOn) {
      alwaysBadge.textContent = "Turn on floating permission below";
      alwaysBadge.classList.remove("ok");
    } else {
      alwaysBadge.textContent = "Paused when closed";
      alwaysBadge.classList.remove("ok");
    }
  }
  if ($("toggleBubbleAlwaysOn")) $("toggleBubbleAlwaysOn").checked = Boolean(status.alwaysOn);

  overlayBadge.textContent = status.overlayGranted ? "Ready over all apps & home screen" : "Permission needed";
  overlayBadge.classList.toggle("ok", Boolean(status.overlayGranted));
  $("toggleOverlayPerm").checked = Boolean(status.overlayRunning || (status.overlayGranted && status.alwaysOn));

  accessBadge.textContent = status.accessibilityEnabled ? "Auto-paste on for all apps" : "Enable once in Accessibility";
  accessBadge.classList.toggle("ok", Boolean(status.accessibilityEnabled));
  $("toggleAccessPerm").checked = Boolean(status.accessibilityEnabled);

  if (autoListenBadge) {
    const ready = Boolean(status.autoListenOnFocus && status.accessibilityEnabled && status.overlayGranted && status.alwaysOn);
    if (ready) {
      autoListenBadge.textContent = "Active while bubble is on";
      autoListenBadge.classList.add("ok");
    } else if (!status.autoListenOnFocus) {
      autoListenBadge.textContent = "Off · Tap bubble manually";
      autoListenBadge.classList.remove("ok");
    } else if (!status.accessibilityEnabled) {
      autoListenBadge.textContent = "Turn on Auto-paste above";
      autoListenBadge.classList.remove("ok");
    } else {
      autoListenBadge.textContent = "Turn on floating bubble";
      autoListenBadge.classList.remove("ok");
    }
  }
  if ($("toggleAutoListenFocus")) $("toggleAutoListenFocus").checked = Boolean(status.autoListenOnFocus);

  if (batteryBadge && batteryBtn) {
    const ok = Boolean(status.batteryUnrestricted);
    batteryBadge.textContent = ok ? "Protected from sleep" : "Recommended for always-on";
    batteryBadge.classList.toggle("ok", ok);
    batteryBtn.textContent = ok ? "Done" : "Allow";
    batteryBtn.disabled = ok;
  }

  if (enableAllBtn) {
    enableAllBtn.textContent =
      allReady && status.accessibilityEnabled ? "Active on all apps ✓" : "Enable for all apps";
  }
  if (resetBtn) resetBtn.disabled = false;
}

// ---------- Bind Events ----------
function bindEvents() {
  // Bottom Nav
  document.querySelectorAll(".bottom-nav .nav-item").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });

  // Onboarding
  $("onboardBackBtn").addEventListener("click", () => {
    if (onboardIndex > 0) {
      onboardIndex--;
      renderOnboardSlide();
    }
  });
  $("onboardNextBtn").addEventListener("click", () => {
    if (onboardIndex < ONBOARD_SLIDES.length - 1) {
      onboardIndex++;
      renderOnboardSlide();
    } else {
      closeOnboarding(true);
    }
  });
  $("onboardSkipBtn").addEventListener("click", () => closeOnboarding(false));
  $("replayOnboardingBtn").addEventListener("click", openOnboarding);

  // Retry buttons
  $("retryBtn").addEventListener("click", () => {
    showErrorBanner(null);
    engine.init({ forceSingleThread: engine.safeMode }).catch((err) => showErrorBanner(err.message));
  });
  $("safeRetryBtn").addEventListener("click", () => {
    showErrorBanner(null);
    engine.init({ forceSingleThread: true }).catch((err) => showErrorBanner(err.message));
  });

  // Home interactions
  $("homeStartBtn").addEventListener("click", () => toggleListening(false));
  $("homeCopyBtn").addEventListener("click", () => {
    const val = $("homeTextarea").value.trim();
    if (!val) return toast("Nothing to copy yet");
    navigator.clipboard?.writeText(val).then(() => toast("Copied to clipboard"));
  });
  $("homeClearBtn").addEventListener("click", () => {
    $("homeTextarea").value = "";
    updateWordBadges();
  });
  $("homeTextarea").addEventListener("input", updateWordBadges);
  $("saveNoteFromHomeBtn").addEventListener("click", async () => {
    const val = $("homeTextarea").value.trim();
    if (!val) return;
    const newNote = {
      id: uid("h"),
      ts: Date.now(),
      appId: MODE_LABELS[state.quickMode]?.appId || "docs",
      mode: state.quickMode,
      lang: state.lang || "en",
      raw: val,
      cleaned: val,
      fillersRemoved: 0,
      corrections: 0,
    };
    state.history.unshift(newNote);
    saveState(state);
    renderNotes();
    updateWordBadges();
    if (currentAuthUser && isCloudAvailable()) {
      syncNoteToCloud(currentAuthUser, newNote).catch(() => {});
      scheduleCloudProfileSync();
    }
    toast("Saved to notes");
  });
  $("viewAllNotesBtn").addEventListener("click", () => switchTab("notes"));
  $("heroLangCard").addEventListener("click", () => {
    const order = ["auto", "en", "hi"];
    const cur = state.model === "auto" ? "auto" : state.lang?.startsWith("hi") ? "hi" : "en";
    setQuickLanguage(order[(order.indexOf(cur) + 1) % order.length]);
  });
  $("heroModeCard").addEventListener("click", () => {
    const modes = ["clean", "raw", "message", "list"];
    state.quickMode = modes[(modes.indexOf(state.quickMode) + 1) % modes.length];
    saveState(state);
    syncHeroPills();
    toast(`Mode: ${MODE_LABELS[state.quickMode].label}`);
  });

  // Speak Screen
  $("speakBackBtn").addEventListener("click", () => switchTab("home"));
  $("speakActionBtn").addEventListener("click", () => toggleListening(false));
  $("speakCancelBtn").addEventListener("click", () => engine.cancelRecording());
  document.querySelectorAll("#formatPills .format-pill").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.quickMode = btn.dataset.mode;
      saveState(state);
      syncHeroPills();
    });
  });
  document.querySelectorAll("#quickLangRow .lang-chip[data-lang]").forEach((btn) => {
    btn.addEventListener("click", () => setQuickLanguage(btn.dataset.lang));
  });
  $("moreLangsBtn").addEventListener("click", () => {
    switchTab("settings");
    $("languagesSection").scrollIntoView({ behavior: "smooth" });
  });
  document.querySelectorAll("[data-demo]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const sample = SAMPLE_UTTERANCES[Number(btn.dataset.demo)];
      if (!sample) return;
      await commitUtterance(sample.raw, sample.lang, state.quickMode, true);
    });
  });

  // Notes Sub-tabs
  document.querySelectorAll(".sub-tab").forEach((btn) => {
    btn.addEventListener("click", () => switchNotesSub(btn.dataset.sub));
  });
  $("notesSearch").addEventListener("input", renderNotes);
  $("clearHistoryBtn").addEventListener("click", () => {
    const removedIds = (state.history || []).filter((n) => n?.id && !n.isSample).map((n) => n.id);
    state.history = [];
    saveState(state);
    renderNotes();
    updateWordBadges();
    if (currentAuthUser && isCloudAvailable()) {
      for (const noteId of removedIds.slice(0, 50)) {
        deleteNoteFromCloud(currentAuthUser, noteId).catch(() => {});
      }
      scheduleCloudProfileSync();
    }
    toast("Notes cleared");
  });

  // Meetings
  $("newMeetingBtn").addEventListener("click", () => {
    const n = {
      id: uid("note"),
      title: `Meeting — ${new Date().toLocaleDateString()}`,
      createdAt: Date.now(),
      lang: "en",
      speakers: ["You", "Guest"],
      segments: [],
      summary: null,
    };
    state.notes.unshift(n);
    activeNoteId = n.id;
    activeSpeaker = "You";
    saveState(state);
    renderMeeting();
  });
  $("meetingTitleInput").addEventListener("input", (e) => {
    const n = getActiveNote();
    if (n) {
      n.title = e.target.value;
      saveState(state);
    }
  });
  $("meetingRecordBtn").addEventListener("click", () => toggleListening(true));
  $("summarizeMeetingBtn").addEventListener("click", () => {
    const n = getActiveNote();
    if (!n) return;
    n.summary = summarizeMeetingLocal(n.segments, n.title);
    saveState(state);
    renderMeeting();
    toast("Summary ready");
  });

  // Words & Shortcuts
  $("dictForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const term = $("dictTerm").value.trim();
    const alias = $("dictAlias").value.trim();
    if (!term) return;
    const entry = { id: uid("d"), term, alias, enabled: true };
    state.dictionary.unshift(entry);
    $("dictTerm").value = "";
    $("dictAlias").value = "";
    saveState(state);
    renderWordsAndShortcuts();
    if (currentAuthUser && isCloudAvailable()) {
      syncDictionaryWordToCloud(currentAuthUser, entry).catch(() => {});
      scheduleCloudProfileSync();
    }
    toast(`Added "${term}"`);
  });
  $("snipForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const trigger = $("snipTrigger").value.trim();
    const expansion = $("snipExpand").value.trim();
    if (!trigger || !expansion) return;
    const snip = { id: uid("s"), trigger, expansion, category: "General", enabled: true };
    state.snippets.unshift(snip);
    $("snipTrigger").value = "";
    $("snipExpand").value = "";
    saveState(state);
    renderWordsAndShortcuts();
    if (currentAuthUser && isCloudAvailable()) {
      syncSnippetToCloud(currentAuthUser, snip).catch(() => {});
      scheduleCloudProfileSync();
    }
    toast("Shortcut saved");
  });

  // Settings
  $("settingsModeSelect").addEventListener("change", (e) => {
    state.quickMode = e.target.value;
    saveState(state);
    syncHeroPills();
  });
  $("settingsAutoCopy").addEventListener("change", (e) => {
    state.autoCopy = e.target.checked;
    saveState(state);
  });
  $("settingsWhisper").addEventListener("change", (e) => {
    state.whisperMode = e.target.checked;
    engine.whisperMode = state.whisperMode;
    saveState(state);
    toast(state.whisperMode ? "Quiet voice boost on" : "Quiet voice boost off");
  });
  $("audioFileInput").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      toast(`Reading ${file.name}…`);
      await engine.transcribeFile(file);
    } catch (err) {
      toast(err.message);
    }
  });
  $("langSearch").addEventListener("input", renderLanguagePacks);

  // Android Native Toggles
  $("btnEnableAllApps")?.addEventListener("click", async () => {
    if (!isNativeAndroid()) {
      toast("Available inside the Swar Type Android app");
      return;
    }
    const status = await getNativeStatus();
    if (!status.overlayGranted) {
      await setBubbleAlwaysOn(true);
      await requestOverlayPermission();
      toast("Allow 'Display over other apps' once for all apps & home screen");
      return;
    }
    await setBubbleAlwaysOn(true);
    await setFloatingBubble(true);
    if (!status.accessibilityEnabled) {
      await openAccessibilitySettings();
      toast("Turn on Swar Type Auto-Type once for all apps");
      return;
    }
    if (!status.batteryUnrestricted) {
      await requestBatteryUnrestricted();
      toast("Allow background running so the bubble stays visible");
      return;
    }
    toast("Bubble is active on all apps & home screen");
    refreshNativeCard();
  });

  $("resetBubblePosBtn")?.addEventListener("click", async () => {
    if (!isNativeAndroid()) {
      toast("Available inside the Swar Type Android app");
      return;
    }
    await resetBubblePosition();
    toast("Bubble moved to bottom-right corner");
  });

  $("toggleBubbleAlwaysOn")?.addEventListener("change", async (e) => {
    if (!isNativeAndroid()) {
      e.target.checked = false;
      toast("Available inside the Swar Type Android app");
      return;
    }
    const enabled = e.target.checked;
    const status = await getNativeStatus();
    await setBubbleAlwaysOn(enabled);
    if (enabled && !status.overlayGranted) {
      await requestOverlayPermission();
      toast("Allow 'Display over other apps' to keep bubble visible");
    } else {
      toast(enabled ? "Bubble stays on when minimized & on home screen" : "Always-on bubble turned off");
    }
    refreshNativeCard();
  });

  $("toggleOverlayPerm").addEventListener("change", async (e) => {
    if (!isNativeAndroid()) {
      e.target.checked = false;
      toast("Available inside the Swar Type Android app");
      return;
    }
    const status = await getNativeStatus();
    if (e.target.checked && !status.overlayGranted) {
      await setBubbleAlwaysOn(true);
      await requestOverlayPermission();
      toast("Allow 'Display over other apps' and come back");
      e.target.checked = false;
      return;
    }
    await setFloatingBubble(e.target.checked);
    toast(e.target.checked ? "Floating bubble is on in the bottom corner" : "Floating bubble hidden");
    refreshNativeCard();
  });

  $("toggleAccessPerm").addEventListener("change", async (e) => {
    if (!isNativeAndroid()) {
      state.autoCopy = e.target.checked;
      saveState(state);
      toast(e.target.checked ? "Auto-copy turned on" : "Auto-copy turned off");
      return;
    }
    await openAccessibilitySettings();
    toast("Turn on Swar Type Auto-Type once for all apps");
    refreshNativeCard();
  });

  $("toggleAutoListenFocus")?.addEventListener("change", async (e) => {
    if (!isNativeAndroid()) {
      e.target.checked = false;
      toast("Available inside the Swar Type Android app");
      return;
    }
    const enabled = e.target.checked;
    const status = await getNativeStatus();
    await setAutoListenOnFocus(enabled);
    if (enabled && !status.accessibilityEnabled) {
      await openAccessibilitySettings();
      toast("Turn on Swar Type Auto-Type once for all apps");
    } else {
      toast(enabled ? "Auto-listen on text box tap is ON" : "Auto-listen turned off");
    }
    refreshNativeCard();
  });

  $("btnBatteryKeepAlive")?.addEventListener("click", async () => {
    if (!isNativeAndroid()) {
      toast("Available inside the Swar Type Android app");
      return;
    }
    await requestBatteryUnrestricted();
    toast("Set Swar Type to Unrestricted so the bubble stays ready");
    setTimeout(refreshNativeCard, 600);
  });

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) refreshNativeCard();
  });
  window.addEventListener("focus", refreshNativeCard);

  if (isNativeAndroid()) {
    bindBubbleListeners({
      onToggle: () => {
        autoFocusActive = false;
        toggleListening(false);
      },
      onHoldStart: () => {
        autoFocusActive = false;
        if (!engine.recording) toggleListening(false);
      },
      onHoldStop: () => {
        if (engine.recording) engine.stopRecording();
      },
      onDismiss: () => {
        autoFocusActive = false;
        resetLiveSystemSession();
        refreshNativeCard();
      },
      onAutoListenStart: () => {
        if (meetingRecording) return;
        if (!engine.recording) {
          autoFocusActive = true;
          lastLiveText = "";
          toggleListening(false);
        } else {
          autoFocusActive = true;
        }
      },
      onAutoListenStop: () => {
        if (autoFocusActive && engine.recording && !meetingRecording) {
          autoFocusActive = false;
          engine.stopRecording();
        }
      },
    });
  }

  // Auth Tabs & Mandatory Legal Checkbox
  document.querySelectorAll(".auth-tab[data-auth-mode]").forEach((btn) => {
    btn.addEventListener("click", () => setAuthMode(btn.dataset.authMode));
  });

  $("authLegalCheck")?.addEventListener("change", () => {
    syncLegalCheckboxUi();
    if ($("authLegalCheck").checked) setAuthNotice("");
  });

  // Legal document links (works on Auth screen AND Settings)
  document.querySelectorAll("[data-open-legal]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      openLegalPage(btn.dataset.openLegal);
    });
  });
  $("legalBackBtn")?.addEventListener("click", closeLegalPage);

  // Email / Password Sign In & Sign Up
  $("authForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!ensureLegalAccepted()) return;
    const name = $("authNameInput")?.value.trim() || "";
    const email = $("authEmailInput")?.value.trim() || "";
    const password = $("authPasswordInput")?.value || "";
    if (!email || !password) {
      setAuthNotice("Please enter both email and password.", true);
      return;
    }
    if (authMode === "signup" && password.length < 6) {
      setAuthNotice("Password must be at least 6 characters long.", true);
      return;
    }
    if (!isCloudAvailable()) {
      setAuthNotice("Connect Supabase to enable Email Sign In / Sign Up and cloud sync.", true);
      return;
    }
    const btn = $("authSubmitBtn");
    const label = $("authSubmitLabel");
    if (btn) btn.disabled = true;
    if (label) label.textContent = authMode === "signup" ? "Creating…" : "Signing in…";
    setAuthNotice("");
    try {
      const user =
        authMode === "signup"
          ? await signUpWithEmail({ name, email, password })
          : await signInWithEmail({ email, password });
      if (user) {
        await handleSignedIn(user);
        toast(authMode === "signup" ? "Welcome to Swar Type!" : "Signed in");
      }
    } catch (err) {
      setAuthNotice(friendlyAuthError(err), true);
    } finally {
      if (btn) btn.disabled = false;
      if (label) label.textContent = authMode === "signup" ? "Continue" : "Sign In";
    }
  });

  // Settings Account actions
  $("syncNowBtn")?.addEventListener("click", async () => {
    if (!currentAuthUser || !isCloudAvailable()) {
      toast("Sign in to sync your notes");
      return;
    }
    try {
      await syncProfileToCloud(currentAuthUser, state);
      for (const note of (state.history || []).slice(0, 30)) {
        if (!note.isSample) await syncNoteToCloud(currentAuthUser, note);
      }
      updateAccountCard();
      toast("Synced to cloud");
    } catch {
      toast("Could not sync right now");
    }
  });

  $("signOutBtn")?.addEventListener("click", async () => {
    if (!currentAuthUser && !hasPersistedAuth()) {
      showAuthGate();
      return;
    }
    try {
      await signOutUser();
    } catch {
      // Clear local session even if offline during sign-out
    }
    currentAuthUser = null;
    currentUserProfile = null;
    activeSignInUid = null;
    state.hasSignedIn = false;
    state.authSession = null;
    saveState(state);
    updateAccountCard();
    showAuthGate();
    toast("Signed out");
  });
}

// ---------- Boot ----------
async function init() {
  // Remove any legacy local-only profile so real Supabase auth is always enforced
  if (state.localProfile) {
    delete state.localProfile;
    saveState(state);
  }

  buildWaveBars();
  updateGreeting();
  $("settingsAutoCopy").checked = state.autoCopy;
  $("settingsWhisper").checked = state.whisperMode;
  syncHeroPills();
  renderNotes();
  renderMeeting();
  renderWordsAndShortcuts();
  updateWordBadges();
  bindEvents();
  refreshNativeCard();
  updateAccountCard();
  setAuthMode("signin");
  syncLegalCheckboxUi();

  // Exact flow:
  // 1) Users who already signed in once: go straight to Home (intro & login NEVER re-open unless they tap Sign out)
  // 2) Users NOT signed in yet: ALWAYS show the 3 how-to-use intro pages -> Email Sign In / Sign Up -> Home
  if (hasPersistedAuth()) {
    hideAuthGate();
  } else {
    openOnboarding();
  }
  updateAppChromeVisibility();

  // Initialize Supabase Email Auth & Postgres sync (if project keys are configured)
  if (isCloudAvailable()) {
    try {
      await initCloud();
      onAuthChange((user) => {
        if (user) {
          handleSignedIn(user);
        } else if (!hasPersistedAuth()) {
          currentAuthUser = null;
          currentUserProfile = null;
          activeSignInUid = null;
          updateAccountCard();
          const onboardingOpen = Boolean($("onboardingOverlay") && !$("onboardingOverlay").hidden);
          const authOpen = Boolean($("authOverlay") && !$("authOverlay").hidden);
          if (!onboardingOpen && !authOpen) {
            openOnboarding();
          }
        } else {
          // Keep the signed-in user on Home (never re-open the login screen after first sign-in)
          currentAuthUser = null;
          updateAccountCard();
          hideAuthGate();
        }
      });
    } catch (err) {
      setAuthNotice(friendlyAuthError(err), true);
    }
  }

  engine.init().catch((err) => {
    showErrorBanner(err.message || "Could not start voice helper.");
    setStatusUI("Tap below to try again", "error");
  });
}

init();
