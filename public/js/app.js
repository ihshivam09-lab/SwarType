import { VoiceEngine } from "./voice-engine.js";
import { formatText, SAMPLE_NOTES } from "./cleanup.js";
import {
  STARTER_PACK_FILES,
  listCachedModels,
  getCacheSizeBytes,
  getStarterPackStatus,
  downloadPackBatch,
  fetchAndCacheModel,
  clearAllCachedModels,
  deleteCachedModel,
} from "./model-cache.js";
import {
  loadState,
  saveState,
  addUsageSeconds,
  getQuotaStatus,
  FREE_HISTORY_LIMIT,
  uid,
} from "./store.js";
import { PLANS, startProCheckout, restorePurchases } from "./billing.js";

const $ = (id) => document.getElementById(id);
const esc = (s) =>
  String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

const state = loadState();
let spokenRaw = "";
let recStartMs = 0;
let editingId = null;
let holdingPointerId = null;
let holdStartY = 0;
let holdCanceled = false;
let currentLevel = 0;
let smoothLevel = 0;
let ringRaf = null;
let cachedSet = new Set();
let downloadingStarter = false;
let lastMsg = "";

// --- Top-layer exit fallback ---
let canDisplayTransition;
function supportsDisplayTransition() {
  if (canDisplayTransition !== undefined) return canDisplayTransition;
  if (!window.CSS?.supports?.("transition-behavior", "allow-discrete") || !document.body) return false;
  const p = document.createElement("div");
  p.style.cssText = "transition: display 1s allow-discrete !important; display: block;";
  document.body.appendChild(p);
  getComputedStyle(p).display;
  p.style.display = "none";
  canDisplayTransition = getComputedStyle(p).display === "block";
  p.remove();
  return canDisplayTransition;
}

async function closeModal(dialog) {
  if (!dialog?.open) return;
  if (!(window.CSS?.supports?.("overlay", "auto") && supportsDisplayTransition())) {
    dialog.setAttribute("data-closing", "");
    const anims = dialog.getAnimations({ subtree: true });
    if (anims.length) {
      await Promise.race([Promise.allSettled(anims.map((a) => a.finished)), new Promise((r) => setTimeout(r, 350))]);
    }
    if (!dialog.hasAttribute("data-closing")) return;
    dialog.removeAttribute("data-closing");
  }
  dialog.close();
}

function wireLightDismiss(dialog) {
  dialog.addEventListener("cancel", (e) => {
    if (e.cancelable) {
      e.preventDefault();
      closeModal(dialog);
    }
  });
  if (!("closedBy" in HTMLDialogElement.prototype)) {
    let downOutside = false;
    const outside = (e) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    dialog.addEventListener("pointerdown", (e) => (downOutside = outside(e)));
    dialog.addEventListener("pointerup", (e) => {
      if (downOutside && outside(e)) closeModal(dialog);
    });
  }
}

// --- Toast & Clipboard ---
function announce(text) {
  if (typeof document.ariaNotify === "function") {
    try { document.ariaNotify(text); return; } catch {}
  }
  const el = $("liveAnnounce");
  const msg = text === lastMsg ? `${text}\u00A0` : text;
  lastMsg = text;
  el.textContent = "";
  requestAnimationFrame(() => (el.textContent = msg));
}

function showToast(text, ms = 2200) {
  if (document.querySelector("dialog[open]")) {
    announce(text);
    return;
  }
  const region = $("toastRegion");
  region.querySelectorAll(".toast-item").forEach((n) => n.remove());
  const el = document.createElement("div");
  el.className = "toast-item";
  el.setAttribute("popover", "manual");

  const span = document.createElement("span");
  span.textContent = text;
  const close = document.createElement("button");
  close.type = "button";
  close.className = "toast-close";
  close.setAttribute("aria-label", "Close");
  close.textContent = "×";
  el.append(span, close);
  region.appendChild(el);

  const dismiss = () => {
    clearTimeout(t);
    try { el.hidePopover?.(); } catch {}
    setTimeout(() => el.remove(), 220);
  };
  close.addEventListener("click", dismiss);
  let t = setTimeout(dismiss, ms);
  el.addEventListener("focusin", () => clearTimeout(t));
  el.addEventListener("focusout", () => (t = setTimeout(dismiss, 1400)));
  try { el.showPopover?.(); } catch { el.classList.add(":popover-open"); }
  announce(text);
}

function legacyCopy(text) {
  const prev = document.activeElement;
  const ta = Object.assign(document.createElement("textarea"), { value: text });
  ta.setAttribute("readonly", "");
  ta.style.cssText = "position:fixed;inset-block-start:0;opacity:0";
  document.body.append(ta);
  ta.select();
  try { return document.execCommand("copy"); }
  finally { ta.remove(); prev?.focus?.({ preventScroll: true }); }
}

async function copyText(text) {
  if (!text) return false;
  try { await navigator.clipboard.writeText(text); return true; }
  catch { return legacyCopy(text); }
}

// --- Sliding Segmented Thumbs ---
function moveThumb(group) {
  if (!group) return;
  const thumb = group.querySelector(".seg-thumb");
  const active = group.querySelector('.seg-btn[aria-pressed="true"]');
  if (!thumb || !active) return;
  thumb.style.width = `${active.offsetWidth}px`;
  thumb.style.transform = `translateX(${active.offsetLeft - 3}px)`;
}

function syncThumbs() {
  moveThumb($("langSegmented"));
  moveThumb($("textModeSegmented"));
}

// --- Theme ---
function applyTheme(theme) {
  state.theme = theme === "dark" ? "dark" : "light";
  const dark = state.theme === "dark";
  document.documentElement.setAttribute("data-theme", state.theme);
  const btn = $("themeToggleBtn");
  btn.setAttribute("aria-pressed", String(dark));
  btn.setAttribute("aria-label", dark ? "Switch to light mode" : "Switch to dark mode");
  saveState(state);
}

// --- Formatting ---
function formatWhen(ts) {
  const mins = Math.round((Date.now() - ts) / 60000);
  if (mins < 1) return "Just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function formatMb(bytes) {
  return `${(bytes / 1e6).toFixed(bytes >= 1e7 ? 0 : 1)} MB`;
}

// --- Live Soundwave Ring ---
function startRing() {
  if (ringRaf) return;
  const ring = $("soundwaveRing");
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const step = (t) => {
    const idlePulse = reduced ? 0 : (Math.sin(t / 320) * 0.5 + 0.5) * 0.14;
    smoothLevel += (Math.min(1, currentLevel + idlePulse) - smoothLevel) * 0.28;
    const scale = 1 + smoothLevel * 0.22;
    ring.style.opacity = String(0.35 + smoothLevel * 0.55);
    ring.style.transform = `scale(${scale.toFixed(3)})`;
    ringRaf = requestAnimationFrame(step);
  };
  ringRaf = requestAnimationFrame(step);
}

function stopRing() {
  if (ringRaf) {
    cancelAnimationFrame(ringRaf);
    ringRaf = null;
  }
  smoothLevel = 0;
  currentLevel = 0;
  const ring = $("soundwaveRing");
  ring.style.opacity = "0";
  ring.style.transform = "scale(1)";
}

// --- Speech Engine ---
const engine = new VoiceEngine({
  onStatus: (label, kind) => setMicState(kind, label),
  onReady: () => {
    $("errorBanner").hidden = true;
    setMicState("ready");
    refreshOfflineUI();
  },
  onInitError: (msg) => {
    if (!msg) {
      $("errorBanner").hidden = true;
      return;
    }
    $("errorText").textContent = "Couldn't start voice right now.";
    $("errorBanner").hidden = false;
    setMicState("error", "Try again");
  },
  onDownload: (info) => {
    const bar = $("liveDownloadBar");
    if (!info) { bar.hidden = true; return; }
    bar.hidden = false;
    const pct = info.total ? Math.min(100, Math.round((info.loaded / info.total) * 100)) : 0;
    $("liveDownloadLabel").textContent = info.stage === "loading" ? `Opening ${info.name}…` : `Downloading ${info.name} · ${pct}%`;
    $("liveDownloadProgress").value = pct;
  },
  onModelLoaded: () => refreshOfflineUI(),
  onAudioLevel: (lvl) => { currentLevel = lvl; },
  onTranscript: ({ frozenText, openText, tailText }) => {
    const settled = frozenText.trim();
    const live = [openText, tailText].filter(Boolean).join(" ").trim();
    $("liveFinal").textContent = settled;
    $("liveSpace").textContent = settled && live ? " " : "";
    $("liveSpeaking").textContent = live;
    $("liveFlow").setAttribute("data-empty", String(!settled && !live));
  },
  onRecordingState: (active) => {
    $("notepadCard").setAttribute("data-listening", String(active));
    $("noteInput").hidden = active;
    $("liveFlow").hidden = !active;
    $("copyBtn").hidden = active;
    $("cancelBtn").hidden = !active;
    $("micPill").setAttribute("aria-pressed", String(active));
    $("micPill").setAttribute("aria-label", active ? "Stop listening" : "Tap mic to speak");
    $("swipeHint").hidden = !(active && state.micMode === "hold");
    if (active) {
      $("liveFinal").textContent = "";
      $("liveSpace").textContent = "";
      $("liveSpeaking").textContent = "";
      $("liveFlow").setAttribute("data-empty", "true");
      recStartMs = Date.now();
      setMicState("listening", "Listening...");
      startRing();
    } else {
      stopRing();
    }
  },
  onStopped: async ({ text, lang }) => {
    $("liveFlow").hidden = true;
    $("noteInput").hidden = false;
    $("copyBtn").hidden = false;
    $("cancelBtn").hidden = true;
    const secs = recStartMs ? Math.max(1, (Date.now() - recStartMs) / 1000) : 0;
    recStartMs = 0;

    if (text && text.trim()) {
      addUsageSeconds(state, secs);
      renderProUI();
      await commitText(text, {
        lang: state.langMode === "hinglish" ? "hinglish" : lang || state.langMode,
        durationSec: Math.round(secs),
        save: true,
      });
    }
    setMicState("ready");
  },
  onError: () => showToast("Something went wrong. Try again."),
});

function setMicState(kind, customText) {
  const pill = $("micPill");
  pill.setAttribute("data-state", kind);
  if (kind === "listening") {
    $("micLabel").textContent = customText || "Listening...";
  } else if (kind === "processing") {
    $("micLabel").textContent = "Finishing...";
  } else if (kind === "loading") {
    $("micLabel").textContent = "Getting ready…";
  } else if (kind === "error") {
    $("micLabel").textContent = "Try again";
  } else if (kind === "cancel-zone") {
    $("micLabel").textContent = "Release to cancel";
  } else {
    $("micLabel").textContent = state.micMode === "hold" ? "Hold to speak" : "Tap mic to speak";
  }
}

// --- Commit & Simple Raw / Clean Toggle ---
async function commitText(rawText, { lang = state.langMode, durationSec = 0, save = true } = {}) {
  spokenRaw = rawText.trim();
  const res = formatText(spokenRaw, { mode: state.textMode, dictionary: state.dictionary });
  $("noteInput").value = res.text;
  updateMeta();

  if (save && res.text) {
    state.history.unshift({
      id: uid("n"),
      ts: Date.now(),
      mode: state.textMode,
      lang: lang || "en",
      durationSec,
      raw: spokenRaw,
      text: res.text,
    });
    if (!state.proActive && state.history.length > FREE_HISTORY_LIMIT) {
      state.history = state.history.slice(0, FREE_HISTORY_LIMIT);
    }
    saveState(state);
    renderHistory();
  }

  if (state.autoCopy && res.text) {
    if (await copyText(res.text)) showToast("Copied!");
  }
}

function updateMeta() {
  const val = $("noteInput").value.trim();
  const count = val ? val.split(/\s+/).length : 0;
  $("wordCount").textContent = `${count} word${count === 1 ? "" : "s"}`;
  $("clearBtn").disabled = !val;
  $("sampleBar").hidden = Boolean(val);
}

function reapplyMode() {
  const src = spokenRaw || $("noteInput").value.trim();
  if (!src) return;
  spokenRaw = src;
  const res = formatText(src, { mode: state.textMode, dictionary: state.dictionary });
  $("noteInput").value = res.text;
  updateMeta();
}

// --- Speak Controls ---
async function startSpeaking() {
  if (getQuotaStatus(state).isLimitReached) {
    renderProUI();
    $("proDialog").showModal();
    showToast("Daily free minutes used up");
    return;
  }
  if (!engine.ready) {
    if (engine.initError) engine.init({ forceSingleThread: true });
    else showToast("Getting ready…");
    return;
  }
  try {
    await engine.startRecording({ langMode: state.langMode, modelIndex: state.modelIndex });
  } catch {
    showToast("Please allow mic access");
    setMicState("ready");
  }
}

function cancelSpeaking() {
  engine.cancelRecording();
  $("liveFlow").hidden = true;
  $("noteInput").hidden = false;
  $("copyBtn").hidden = false;
  $("cancelBtn").hidden = true;
  showToast("Cancelled");
}

function syncLangUI() {
  const presets = ["auto", "hi", "en", "hinglish"];
  const custom = !presets.includes(state.langMode);
  document.querySelectorAll("#langSegmented .seg-btn").forEach((b) => {
    b.setAttribute("aria-pressed", String(b.dataset.lang === state.langMode));
  });
  const more = $("moreLangBtn");
  more.toggleAttribute("data-custom", custom);
  $("moreLangLabel").textContent = custom ? state.langMode.split("-")[0].toUpperCase() : "+";
  moveThumb($("langSegmented"));
}

function syncTextModeUI() {
  document.querySelectorAll("#textModeSegmented .seg-btn").forEach((b) => {
    b.setAttribute("aria-pressed", String(b.dataset.mode === state.textMode));
  });
  moveThumb($("textModeSegmented"));
}

// --- Pro & Daily Free Minutes ---
function renderProUI() {
  const q = getQuotaStatus(state);
  const cur = state.planCurrency || "INR";
  const plan = PLANS[cur] || PLANS.INR;

  $("proOpenBtn").toggleAttribute("data-pro", state.proActive);
  $("usageLabel").textContent = state.proActive ? "Unlimited (Pro)" : `${q.usedMin.toFixed(1)} / ${q.limitMin} min`;
  $("usageProgress").value = state.proActive ? 0 : Math.min(q.limitMin, q.usedMin);

  document.querySelectorAll("#currencyToggle .seg-btn").forEach((b) => {
    b.setAttribute("aria-pressed", String(b.dataset.currency === cur));
  });
  $("freePriceLabel").textContent = `${plan.symbol}0`;
  $("proPriceLabel").innerHTML = `${plan.symbol}${plan.monthly}<small>/mo</small>`;

  $("dictProTag").textContent = state.proActive ? "ON" : "PRO";
  $("previewProBtn").textContent = state.proActive ? "Back to Free" : "Preview Pro";
  $("upgradeProBtn").textContent = state.proActive ? "Pro is active" : "Upgrade to Pro";
  $("upgradeProBtn").disabled = state.proActive;
}

// --- Offline Downloads ---
async function refreshOfflineUI() {
  const [starter, list, bytes] = await Promise.all([
    getStarterPackStatus(),
    listCachedModels(),
    getCacheSizeBytes(),
  ]);
  cachedSet = new Set(list);
  $("offlineStatusDot").hidden = !starter.cached;
  $("cacheSizeLabel").textContent = `${formatMb(bytes)} saved`;
  $("offlineCard").hidden = starter.cached || state.offlineBannerDismissed;

  const btn = $("proDownloadStarterBtn");
  btn.textContent = starter.cached ? "Downloaded" : "Download Hindi & English";
  btn.disabled = starter.cached;
  if ($("langDialog").open) renderLangPacks();
}

async function runStarterDownload() {
  if (downloadingStarter) return;
  downloadingStarter = true;
  $("offlineProgressWrap").hidden = false;
  $("modalProgressWrap").hidden = false;
  $("downloadOfflineBtn").disabled = true;
  $("proDownloadStarterBtn").disabled = true;
  $("offlineCardTitle").textContent = "Downloading…";

  try {
    await engine.loadRuntimeManifest();
    await downloadPackBatch(STARTER_PACK_FILES, engine.getModelSizeMap(), {
      onProgress: ({ percent, loaded, total }) => {
        $("offlineProgressBar").value = percent;
        $("offlineProgressLabel").textContent = `${percent}%`;
        $("modalProgressBar").value = percent;
        $("modalProgressLabel").textContent = `${percent}%`;
        $("offlineCardSub").textContent = `${formatMb(loaded)} / ${formatMb(total)}`;
      },
    });
    showToast("Ready for offline use");
    await refreshOfflineUI();
    if (!engine.ready && !engine.initializing) engine.init();
  } catch {
    showToast("Download failed — check internet");
    $("offlineCardTitle").textContent = "Use without internet";
    $("offlineCardSub").textContent = "Download Hindi & English · about 65 MB";
  } finally {
    downloadingStarter = false;
    $("offlineProgressWrap").hidden = true;
    $("modalProgressWrap").hidden = true;
    $("downloadOfflineBtn").disabled = false;
  }
}

function renderLangPacks() {
  const list = $("langPackList");
  const q = ($("langSearch").value || "").trim().toLowerCase();
  if (!engine.MODELS.length) {
    list.innerHTML = `<li class="empty-state">Loading languages…</li>`;
    return;
  }
  const rows = engine.MODELS.map((m, idx) => ({ m, idx })).filter(({ m }) => {
    const names = m.langs.map((l) => engine.langName(l)).join(" ");
    return !q || `${m.name} ${names}`.toLowerCase().includes(q);
  });
  if (!rows.length) {
    list.innerHTML = `<li class="empty-state">No languages found</li>`;
    return;
  }
  list.innerHTML = rows
    .map(({ m, idx }) => {
      const saved = cachedSet.has(m.file);
      return `
        <li class="lang-pack-item">
          <div>
            <strong>${esc(m.name)}</strong>
            <small>${m.mb} MB · ${saved ? "Ready offline" : "Online"}</small>
          </div>
          <div class="lang-pack-actions">
            ${
              saved
                ? `<button type="button" class="btn btn-sm btn-ghost" data-del-pack="${esc(m.file)}">Remove</button>`
                : `<button type="button" class="btn btn-sm" data-dl-pack="${idx}">Save</button>`
            }
            <button type="button" class="btn btn-sm btn-primary" data-use-pack="${idx}" data-use-lang="${esc(m.langs[0])}">Use</button>
          </div>
        </li>
      `;
    })
    .join("");
}

function renderMyWords() {
  const list = $("dictList");
  if (!state.dictionary.length) {
    list.innerHTML = `<li class="empty-state" style="padding:10px 0">No custom words yet.</li>`;
    return;
  }
  list.innerHTML = state.dictionary
    .map(
      (d) => `
      <li class="dict-item">
        <span><strong>${esc(d.term)}</strong>${d.alias ? `<small>← ${esc(d.alias)}</small>` : ""}</span>
        <button type="button" class="btn btn-sm btn-ghost danger-text" data-del-dict="${esc(d.id)}" aria-label="Remove ${esc(d.term)}">×</button>
      </li>`
    )
    .join("");
}

// --- Saved Notes Drawer ---
function renderHistory() {
  const q = ($("historySearch").value || "").trim().toLowerCase();
  const items = state.history.filter((h) => !q || h.text.toLowerCase().includes(q) || h.lang.toLowerCase().includes(q));
  $("historyBadge").hidden = state.history.length === 0;
  $("historyEmpty").hidden = items.length > 0;
  $("historyLimitNote").hidden = state.proActive || state.history.length < FREE_HISTORY_LIMIT - 2;
  if (!$("historyLimitNote").hidden) {
    $("historyLimitNote").textContent = `Free plan saves your last ${FREE_HISTORY_LIMIT} notes.`;
  }

  $("historyList").innerHTML = items
    .map((h) => {
      const editing = editingId === h.id;
      return `
        <li class="history-item" data-hid="${esc(h.id)}">
          <div class="history-item-meta">
            <span class="mini-tag">${esc(h.lang)}</span>
            <span>${formatWhen(h.ts)}</span>
          </div>
          ${
            editing
              ? `<textarea class="history-edit-box" data-edit-box="${esc(h.id)}" aria-label="Edit note">${esc(h.text)}</textarea>`
              : `<p class="history-text">${esc(h.text)}</p>`
          }
          <div class="history-actions">
            ${
              editing
                ? `<button type="button" data-save-edit="${esc(h.id)}">Save</button>
                   <button type="button" data-cancel-edit="1">Cancel</button>`
                : `<button type="button" data-open-hist="${esc(h.id)}">Open</button>
                   <button type="button" data-copy-hist="${esc(h.id)}">Copy</button>
                   <button type="button" data-edit-hist="${esc(h.id)}">Edit</button>
                   <button type="button" class="del-btn" data-del-hist="${esc(h.id)}">Delete</button>`
            }
          </div>
        </li>
      `;
    })
    .join("");
}

function setupDrawer() {
  const drawer = $("historyDrawer");
  const openBtn = $("historyOpenBtn");
  const scroller = drawer.querySelector(".Drawer-scroller");
  const sheet = drawer.querySelector(".Drawer-sheet");

  async function open() {
    renderHistory();
    drawer.showModal();
    if (!CSS.supports("scroll-initial-target", "nearest")) {
      scroller.scrollTo({ left: 0, behavior: "instant" });
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    }
    scroller.scrollTo({ left: sheet.offsetWidth, behavior: "auto" });
  }
  const close = () => scroller.scrollTo({ left: 0, behavior: "auto" });

  const obs = new IntersectionObserver(
    (entries) => {
      const e = entries.at(-1);
      if (e.intersectionRatio < 0.01 && drawer.open) {
        drawer.close();
        openBtn.setAttribute("aria-expanded", "false");
        editingId = null;
      } else if (e.intersectionRatio >= 0.99) {
        openBtn.setAttribute("aria-expanded", "true");
      }
    },
    { root: drawer, threshold: [0.01, 1] }
  );
  obs.observe(sheet);

  if (!CSS.supports("animation-timeline: scroll()")) {
    scroller.addEventListener("scroll", () => {
      const ratio = sheet.offsetWidth ? Math.min(1, Math.max(0, scroller.scrollLeft / sheet.offsetWidth)) : 0;
      drawer.style.setProperty("--drawer-backdrop", String(ratio));
    });
  }

  openBtn.addEventListener("click", open);
  $("historyCloseBtn").addEventListener("click", close);
  drawer.addEventListener("click", (e) => { if (!sheet.contains(e.target)) close(); });
  drawer.addEventListener("cancel", (e) => { if (e.cancelable) { e.preventDefault(); close(); } });

  // Swipe left to delete a saved note
  let swiped = null, startX = 0, dx = 0;
  $("historyList").addEventListener("pointerdown", (e) => {
    if (e.target.closest("button, textarea")) return;
    swiped = e.target.closest(".history-item");
    startX = e.clientX; dx = 0;
  });
  $("historyList").addEventListener("pointermove", (e) => {
    if (!swiped) return;
    dx = Math.min(0, e.clientX - startX);
    if (dx < -8) {
      swiped.style.transform = `translateX(${dx}px)`;
      swiped.style.opacity = String(Math.max(0.35, 1 + dx / 180));
    }
  });
  const end = () => {
    if (!swiped) return;
    const item = swiped; swiped = null;
    if (dx < -96) {
      state.history = state.history.filter((h) => h.id !== item.dataset.hid);
      saveState(state); renderHistory(); showToast("Note deleted");
    } else {
      item.style.transform = ""; item.style.opacity = "";
    }
  };
  $("historyList").addEventListener("pointerup", end);
  $("historyList").addEventListener("pointercancel", end);
  return { close };
}

function bindEvents(drawer) {
  // Language pill
  $("langSegmented").addEventListener("click", (e) => {
    const btn = e.target.closest(".seg-btn");
    if (!btn) return;
    state.langMode = btn.dataset.lang;
    state.modelIndex = "auto";
    saveState(state);
    syncLangUI();
    showToast(btn.textContent);
  });

  $("moreLangBtn").addEventListener("click", async () => {
    await engine.loadRuntimeManifest().catch(() => {});
    renderLangPacks();
    $("langDialog").showModal();
  });

  // Raw / Clean toggle
  $("textModeSegmented").addEventListener("click", (e) => {
    const btn = e.target.closest(".seg-btn");
    if (!btn) return;
    state.textMode = btn.dataset.mode;
    saveState(state);
    syncTextModeUI();
    reapplyMode();
  });

  // Tap anywhere inside notepad card to focus keyboard editing
  $("notepadBody").addEventListener("click", () => {
    if (!engine.recording) $("noteInput").focus();
  });

  $("noteInput").addEventListener("input", () => {
    spokenRaw = $("noteInput").value;
    updateMeta();
  });

  // Sample chips
  $("sampleChips").addEventListener("click", async (e) => {
    const chip = e.target.closest(".sample-chip");
    if (!chip) return;
    const s = SAMPLE_NOTES.find((x) => x.id === chip.dataset.sample);
    if (s) await commitText(s.raw, { lang: s.lang, durationSec: 0, save: true });
  });

  // Clear & Copy buttons
  $("clearBtn").addEventListener("click", () => {
    $("noteInput").value = "";
    spokenRaw = "";
    updateMeta();
  });

  $("copyBtn").addEventListener("click", async () => {
    const val = $("noteInput").value.trim();
    if (!val) { showToast("Nothing to copy yet"); return; }
    if (await copyText(val)) showToast("Copied!");
  });

  // Tap / Hold mode toggle
  $("micModeBtn").addEventListener("click", () => {
    state.micMode = state.micMode === "tap" ? "hold" : "tap";
    $("micModeLabel").textContent = state.micMode === "hold" ? "Hold" : "Tap";
    saveState(state);
    if (!engine.recording) setMicState(engine.ready ? "ready" : engine.initError ? "error" : "loading");
    showToast(state.micMode === "hold" ? "Hold to speak" : "Tap to speak");
  });

  // Mic pill (supports BOTH Tap and Hold + slide up to cancel)
  const pill = $("micPill");
  pill.addEventListener("click", (e) => {
    if (state.micMode === "hold") { e.preventDefault(); return; }
    if (engine.recording) engine.stopRecording();
    else startSpeaking();
  });
  pill.addEventListener("pointerdown", (e) => {
    if (state.micMode !== "hold" || e.button > 0) return;
    holdingPointerId = e.pointerId;
    holdStartY = e.clientY;
    holdCanceled = false;
    pill.setAttribute("data-holding", "true");
    pill.setPointerCapture?.(e.pointerId);
    if (!engine.recording) startSpeaking();
  });
  pill.addEventListener("pointermove", (e) => {
    if (holdingPointerId !== e.pointerId || !engine.recording) return;
    const cancel = holdStartY - e.clientY > 56;
    if (cancel !== holdCanceled) {
      holdCanceled = cancel;
      setMicState(cancel ? "cancel-zone" : "listening");
    }
  });
  const endHold = (e) => {
    if (holdingPointerId !== e.pointerId) return;
    holdingPointerId = null;
    pill.removeAttribute("data-holding");
    if (holdCanceled) { holdCanceled = false; cancelSpeaking(); }
    else if (engine.recording) engine.stopRecording();
  };
  pill.addEventListener("pointerup", endHold);
  pill.addEventListener("pointercancel", endHold);
  $("cancelBtn").addEventListener("click", cancelSpeaking);

  // Theme toggle
  $("themeToggleBtn").addEventListener("click", () => {
    const next = state.theme === "dark" ? "light" : "dark";
    applyTheme(next);
  });

  // Offline download card & retry
  $("retryBtn").addEventListener("click", () => engine.init({ forceSingleThread: true }));
  $("downloadOfflineBtn").addEventListener("click", runStarterDownload);
  $("proDownloadStarterBtn").addEventListener("click", runStarterDownload);
  $("laterOfflineBtn").addEventListener("click", () => {
    state.offlineBannerDismissed = true;
    saveState(state);
    $("offlineCard").hidden = true;
  });

  // Pro modal
  $("proOpenBtn").addEventListener("click", async () => {
    await refreshOfflineUI();
    renderProUI();
    renderMyWords();
    $("proDialog").showModal();
  });
  $("openLanguagesBtn").addEventListener("click", async () => {
    await closeModal($("proDialog"));
    await engine.loadRuntimeManifest().catch(() => {});
    renderLangPacks();
    $("langDialog").showModal();
  });
  document.querySelectorAll("[data-close-modal]").forEach((b) => {
    b.addEventListener("click", () => closeModal($(b.dataset.closeModal)));
  });
  ["proDialog", "langDialog"].forEach((id) => wireLightDismiss($(id)));

  $("currencyToggle").addEventListener("click", (e) => {
    const btn = e.target.closest(".seg-btn");
    if (!btn) return;
    state.planCurrency = btn.dataset.currency;
    saveState(state);
    renderProUI();
  });
  $("upgradeProBtn").addEventListener("click", async () => {
    const res = await startProCheckout({ currency: state.planCurrency, interval: "monthly" });
    if (res?.status === "unconfigured") $("checkoutNote").textContent = res.message;
    else if (res?.status === "success") {
      state.proActive = true; saveState(state); renderProUI();
      await closeModal($("proDialog")); showToast("Welcome to Pro!");
    }
  });
  $("restoreBtn").addEventListener("click", async () => {
    const res = await restorePurchases();
    $("checkoutNote").textContent = res.restored ? "Restored!" : "Ready for Razorpay or Google Play Billing.";
  });
  $("previewProBtn").addEventListener("click", () => {
    state.proActive = !state.proActive;
    saveState(state);
    renderProUI();
  });
  $("clearCacheBtn").addEventListener("click", async () => {
    await clearAllCachedModels();
    state.offlineBannerDismissed = false;
    saveState(state);
    await refreshOfflineUI();
    showToast("Downloads cleared");
  });

  $("prefAutoCopy").addEventListener("change", (e) => { state.autoCopy = e.target.checked; saveState(state); });
  $("prefQuietBoost").addEventListener("change", (e) => {
    state.quietBoost = e.target.checked;
    engine.quietBoost = e.target.checked;
    saveState(state);
  });

  // My words
  $("addDictForm").addEventListener("submit", (e) => {
    e.preventDefault();
    if (!state.proActive && state.dictionary.length >= 3) {
      $("checkoutNote").textContent = "Upgrade to Pro to add more custom words.";
      return;
    }
    const term = $("dictTermInput").value.trim();
    const alias = $("dictAliasInput").value.trim();
    if (!term) return;
    state.dictionary.unshift({ id: uid("d"), term, alias, enabled: true });
    saveState(state);
    $("dictTermInput").value = "";
    $("dictAliasInput").value = "";
    renderMyWords();
  });
  $("dictList").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-del-dict]");
    if (!btn) return;
    state.dictionary = state.dictionary.filter((d) => d.id !== btn.dataset.delDict);
    saveState(state);
    renderMyWords();
  });

  // Languages list
  $("langSearch").addEventListener("input", renderLangPacks);
  $("langPackList").addEventListener("click", async (e) => {
    const dl = e.target.closest("[data-dl-pack]");
    if (dl) {
      const m = engine.MODELS[Number(dl.dataset.dlPack)];
      if (!m) return;
      dl.disabled = true; dl.textContent = "…";
      try {
        await fetchAndCacheModel(m.file, {
          approxMb: m.mb, decompress: false,
          onProgress: ({ loaded, total }) => (dl.textContent = `${Math.min(100, Math.round((loaded / (total || m.mb * 1e6)) * 100))}%`),
        });
        await refreshOfflineUI(); renderLangPacks();
      } catch { dl.textContent = "Retry"; dl.disabled = false; }
      return;
    }
    const del = e.target.closest("[data-del-pack]");
    if (del) { await deleteCachedModel(del.dataset.delPack); await refreshOfflineUI(); renderLangPacks(); return; }
    const use = e.target.closest("[data-use-pack]");
    if (use) {
      state.modelIndex = use.dataset.usePack;
      state.langMode = use.dataset.useLang;
      saveState(state);
      syncLangUI();
      await closeModal($("langDialog"));
      showToast(engine.langName(state.langMode));
    }
  });

  // Saved Notes actions
  $("historySearch").addEventListener("input", renderHistory);
  $("clearHistoryBtn").addEventListener("click", () => {
    state.history = []; saveState(state); renderHistory(); showToast("Saved notes cleared");
  });
  $("historyList").addEventListener("click", async (e) => {
    const copy = e.target.closest("[data-copy-hist]");
    if (copy) {
      const item = state.history.find((h) => h.id === copy.dataset.copyHist);
      if (item && (await copyText(item.text))) showToast("Copied!");
      return;
    }
    const open = e.target.closest("[data-open-hist]");
    if (open) {
      const item = state.history.find((h) => h.id === open.dataset.openHist);
      if (item) {
        spokenRaw = item.raw || item.text;
        $("noteInput").value = item.text;
        updateMeta();
        drawer.close();
      }
      return;
    }
    const edit = e.target.closest("[data-edit-hist]");
    if (edit) {
      editingId = edit.dataset.editHist; renderHistory();
      document.querySelector(`[data-edit-box="${editingId}"]`)?.focus();
      return;
    }
    const save = e.target.closest("[data-save-edit]");
    if (save) {
      const box = document.querySelector(`[data-edit-box="${save.dataset.saveEdit}"]`);
      const item = state.history.find((h) => h.id === save.dataset.saveEdit);
      if (item && box) { item.text = box.value.trim(); saveState(state); }
      editingId = null; renderHistory(); return;
    }
    if (e.target.closest("[data-cancel-edit]")) { editingId = null; renderHistory(); return; }
    const del = e.target.closest("[data-del-hist]");
    if (del) {
      state.history = state.history.filter((h) => h.id !== del.dataset.delHist);
      saveState(state); renderHistory();
    }
  });

  // Escape cancels active listening
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && engine.recording) cancelSpeaking();
  });
  window.addEventListener("resize", syncThumbs);
}

async function boot() {
  applyTheme(state.theme);
  $("prefAutoCopy").checked = state.autoCopy;
  $("prefQuietBoost").checked = state.quietBoost;
  engine.quietBoost = state.quietBoost;
  $("micModeLabel").textContent = state.micMode === "hold" ? "Hold" : "Tap";

  $("sampleChips").innerHTML = SAMPLE_NOTES.map(
    (s) => `<button type="button" class="sample-chip" data-sample="${esc(s.id)}">${esc(s.label)}</button>`
  ).join("");

  renderProUI();
  renderMyWords();
  syncLangUI();
  syncTextModeUI();
  updateMeta();
  renderHistory();

  const drawer = setupDrawer();
  bindEvents(drawer);

  if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});

  requestAnimationFrame(syncThumbs);
  document.fonts?.ready?.then(syncThumbs);

  await refreshOfflineUI();
  engine.init();
}

boot();
