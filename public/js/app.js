import { VoiceEngine } from "./voice-engine.js";
import {
  TARGET_APPS,
  SAMPLE_UTTERANCES,
  processTranscriptLocal,
  refineWithLLM,
  summarizeMeetingLocal,
  detectDictionarySuggestion,
} from "./flow-pipeline.js";
import { loadState, saveState, uid } from "./store.js";
import {
  isNativeAndroid,
  getNativeStatus,
  requestOverlayPermission,
  openAccessibilitySettings,
  setFloatingBubble,
  updateBubbleState,
  autoInsertSystemText,
  bindBubbleListeners,
} from "./native-bridge.js";

const $ = (id) => document.getElementById(id);
const esc = (s) =>
  String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

const state = loadState();
let activeView = "dictate";
let activeNoteId = state.notes[0]?.id || null;
let activeSpeaker = state.notes[0]?.speakers?.[0] || "You";
let noteRecordingActive = false;
let noteStartTs = 0;
let lastAudioUrl = null;
let lastCommittedRange = null; // { start, end, text } for learn-word diff suggestion
let lastPipelineResult = null;
let lastWavBlob = null;
let pendingLearn = null;
let langFilterGroup = "all";
let onboardStep = 0;
let shortcutHeld = false;

const INDIC_FILES = new Set(["hi-mr-ur.tzf", "gu-bn-pa-si-or-as.tzf", "ta-te-kn-ml.tzf", "bn.tzf"]);
const EUROPE_FILES = new Set([
  "en-ru-uk.tzf", "en-es-it-pt.tzf", "fr-de.tzf", "pl-cs-sk.tzf", "bg-sr-hr-bs-sl-mk.tzf",
  "nl-sv-no-da-is-af.tzf", "hu-fi-et.tzf", "ro-sq.tzf", "el.tzf", "lt-lv.tzf", "be.tzf",
]);

const ONBOARD_SLIDES = [
  {
    title: "1. Place your cursor & trigger Flow",
    body: "Pick any target app surface (Gmail, WhatsApp, Notion, Google Docs, VS Code, or ChatGPT). Hold your shortcut key (default Alt) to speak, release to insert—or switch to Hands-Free mode with the floating Flow Bubble.",
  },
  {
    title: "2. Speak naturally in 75+ languages",
    body: "SwarType runs locally on your device and automatically detects Hindi, English, Hinglish, Marathi, Tamil, Spanish, Arabic, Japanese, and 60+ more languages with zero audio leaving your device.",
  },
  {
    title: "3. Auto-cleanup, tone & snippets",
    body: "Filler words ('um', 'uh', 'matlab', 'arre') vanish, mid-sentence self-corrections resolve ('Tuesday—actually, make that Wednesday' → 'Wednesday'), custom dictionary terms apply, and voice snippets expand instantly.",
  },
  {
    title: "4. Bot-free Flow Notetaker",
    body: "Record meetings directly in the Notetaker tab with speaker chips, clickable timestamps, local extractive summaries & action items (or optional BYO Gemini/OpenAI key in Settings).",
  },
];

let toastTimer = null;
function toast(msg) {
  const el = $("toast");
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 2600);
}

function applyTheme(theme) {
  state.theme = theme;
  document.documentElement.setAttribute("data-theme", theme);
  const btn = $("themeBtn");
  btn.setAttribute("aria-pressed", String(theme === "dark"));
  btn.textContent = theme === "dark" ? "☀" : "◐";
  saveState(state);
}

function formatTime(sec) {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
}

function updateWordCount() {
  const text = $("editorTextarea").value.trim();
  const wc = text ? text.split(/\s+/).length : 0;
  $("wordCountLabel").textContent = `${wc} word${wc === 1 ? "" : "s"}`;
}

function setEngineStatus(text, kind = "ready") {
  const isNarrow = window.innerWidth <= 720;
  const compact =
    kind === "ready"
      ? "Ready"
      : kind === "listening"
        ? "Listening"
        : kind === "processing"
          ? "Working…"
          : kind === "loading"
            ? "Loading…"
            : "Error";
  $("engineStatusText").textContent = isNarrow ? compact : text;
  $("enginePill").setAttribute("data-state", kind);
  $("enginePill").title = text;
  if (kind === "listening") {
    $("bubbleState").textContent = "Listening…";
  } else if (kind === "processing") {
    $("bubbleState").textContent = "Processing…";
  } else if (kind === "loading") {
    $("bubbleState").textContent = "Loading…";
  } else if (kind === "error") {
    $("bubbleState").textContent = "Error";
  } else {
    $("bubbleState").textContent = "Ready";
  }
}

function showEngineErrorBanner(msg) {
  const banner = $("engineErrorBanner");
  if (!msg) {
    banner.hidden = true;
    return;
  }
  $("engineErrorText").textContent = msg;
  banner.hidden = false;
}

function updateBubbleMeta() {
  const app = TARGET_APPS.find((a) => a.id === state.targetApp) || TARGET_APPS[0];
  const langTag =
    engine.selectedModel === "auto"
      ? (engine.currentLang || "AUTO").toUpperCase()
      : (engine.selectedLang || "EN").toUpperCase();
  const whisperTag = state.whisperMode ? " · WHISPER" : "";
  $("bubbleLang").textContent = `${langTag} · ${app.name.split(" ")[0].toUpperCase()}${whisperTag}`;
}

function setVoiceLevel(level) {
  document.documentElement.style.setProperty("--voice-level", level.toFixed(3));
  const bars = $("bubbleWave").querySelectorAll("i");
  const weights = [0.55, 0.95, 1.0, 0.85, 0.5];
  bars.forEach((bar, i) => {
    const h = 6 + Math.round(level * 16 * weights[i] * (0.85 + Math.sin(Date.now() / 90 + i) * 0.15));
    bar.style.height = `${Math.max(5, Math.min(22, h))}px`;
  });
}

// ---------- On-device voice engine ----------
const engine = new VoiceEngine({
  onStatus: (msg, kind) => setEngineStatus(msg, kind),
  onInitError: (errMsg) => showEngineErrorBanner(errMsg),
  onReady: (info) => {
    showEngineErrorBanner(null);
    populateModelSelects();
    renderLanguages();
    renderDiagnostics(info);
    updateBubbleMeta();
  },
  onDownload: (dl) => {
    const bar = $("downloadBar");
    if (!dl) {
      bar.hidden = true;
      return;
    }
    bar.hidden = false;
    const pct = dl.total ? Math.round((dl.loaded / dl.total) * 100) : 0;
    $("downloadLabel").textContent =
      dl.stage === "initializing"
        ? `Initializing ${dl.name}…`
        : `Downloading ${dl.name} (${(dl.loaded / 1e6).toFixed(1)} / ${(dl.total / 1e6).toFixed(1)} MB)`;
    $("downloadProgress").value = pct;
  },
  onModelLoaded: (file, ms) => {
    toast(`Loaded ${file} (${(ms / 1000).toFixed(1)}s)`);
    renderLanguages();
    renderDiagnostics();
  },
  onAudioLevel: (lvl) => setVoiceLevel(lvl),
  onRecordingState: (isRec) => {
    $("composerCard").classList.toggle("is-listening", isRec);
    $("flowBubble").classList.toggle("is-listening", isRec);
    $("liveStrip").hidden = !isRec;
    $("bubbleCancelBtn").hidden = !isRec;
    $("bubbleMicBtn").textContent = isRec ? "Stop" : "Dictate";
    $("headerRecordBtn").textContent = isRec ? "Stop dictation" : "Start dictation";
    $("headerRecordBtn").classList.toggle("btn-accent", isRec);
    $("headerRecordBtn").classList.toggle("btn-primary", !isRec);
    if (isNativeAndroid()) {
      updateBubbleState(isRec, isRec ? "Listening…" : "Speak");
    }
    if (noteRecordingActive || isRec) {
      $("noteRecordBtn").textContent = noteRecordingActive ? "Stop recording" : "Start recording";
      $("noteRecordBtn").classList.toggle("btn-danger", noteRecordingActive);
    }
    if (!isRec) {
      $("liveOpen").textContent = "";
      $("liveTail").textContent = "";
      setVoiceLevel(0);
    }
  },
  onTranscriptUpdate: ({ openText, tailText }) => {
    $("liveOpen").textContent = openText;
    $("liveTail").textContent = tailText;
  },
  onLidUpdate: (r, sec, minP) => {
    $("lidCard").hidden = false;
    $("lidBars").innerHTML = r.top
      .map(
        (t) => `<div class="lid-row">
          <span>${esc(engine.langName(t.lang).split(" ")[0])}</span>
          <div class="lid-bar-bg"><div class="lid-bar-fill" style="width:${Math.round(t.p * 100)}%"></div></div>
          <span>${Math.round(t.p * 100)}%</span>
        </div>`
      )
      .join("");
    $("lidSummary").textContent = `${sec.toFixed(1)}s speech · ${r.sure ? `Confirmed ${engine.langName(r.lang)}` : `Needs ${Math.round(minP * 100)}% confidence`}`;
    updateBubbleMeta();
  },
  onLanguageSwitch: (lang, p, sure) => {
    toast(`${sure ? "Detected" : "Switched to"} ${engine.langName(lang)} (${Math.round(p * 100)}%)`);
    updateBubbleMeta();
  },
  onStopped: async ({ text, words, audioBlob, lang }) => {
    lastWavBlob = audioBlob;
    $("saveWavBtn").hidden = !audioBlob;
    if (audioBlob) {
      showAudioPlayback(URL.createObjectURL(audioBlob), words);
    }

    if (noteRecordingActive) {
      noteRecordingActive = false;
      $("noteRecordBtn").textContent = "Start recording";
      $("noteRecordBtn").classList.remove("btn-danger");
      if (text && text.trim()) {
        await commitMeetingSegment(text, lang);
      }
      setEngineStatus("Ready · Note saved", "ready");
      return;
    }

    if (text && text.trim()) {
      await commitDictation(text, lang, state.targetApp, false);
    } else {
      setEngineStatus("Ready · No speech detected", "ready");
    }
  },
  onFileProgress: (done, lang) => {
    setEngineStatus(`Transcribing ${lang ? engine.langName(lang) : ""}… ${Math.round(done * 100)}%`, "processing");
  },
  onFileDone: async ({ rtf, lang, text, words }) => {
    $("fileRtfLabel").textContent = `${engine.langName(lang)} · ${(1 / Math.max(rtf, 0.001)).toFixed(1)}× faster than real time`;
    if (lastAudioUrl) showAudioPlayback(lastAudioUrl, words);
    if (text && text.trim()) {
      await commitDictation(text, lang, state.targetApp, false);
    }
    setEngineStatus(`Done · ${engine.langName(lang)}`, "ready");
    toast("File transcription complete");
  },
  onError: (err) => {
    toast(err);
    setEngineStatus("Ready (check alert)", "error");
    noteRecordingActive = false;
  },
});

function showAudioPlayback(url, words = []) {
  $("audioPlayerWrap").hidden = false;
  const pl = $("audioPlayer");
  pl.src = url;
  const stream = $("wordStream");
  if (!words.length) {
    stream.textContent = "No word timestamps available.";
    return;
  }
  stream.innerHTML = words
    .map((w, i) => {
      if (w.text === "\n" || w.text === "\n\n") return w.text;
      const sp = i > 0 && !w.join ? " " : "";
      const t = typeof w.start === "number" ? w.start.toFixed(2) : "0";
      return `${sp}<span class="w-tok click" data-t="${t}">${esc(w.text)}</span>`;
    })
    .join("");
}

// ---------- Dictation commit & cursor insertion ----------
function insertAtCursor(el, text) {
  const start = el.selectionStart ?? el.value.length;
  const end = el.selectionEnd ?? el.value.length;
  const before = el.value.slice(0, start);
  const after = el.value.slice(end);
  const leadSpace = before && !/[\s\n]$/.test(before) && !/^[\n,.;:!?]/.test(text) ? " " : "";
  const trailSpace = after && !/^[\s\n]/.test(after) ? " " : "";
  const inserted = `${leadSpace}${text}${trailSpace}`;
  el.value = before + inserted + after;
  const newPos = before.length + inserted.length;
  el.setSelectionRange(newPos, newPos);
  el.focus();
  lastCommittedRange = { start: before.length + leadSpace.length, end: before.length + leadSpace.length + text.length, text };
  updateWordCount();
}

async function commitDictation(rawText, lang, appId, isSample = false) {
  const local = processTranscriptLocal(rawText, {
    appId,
    dictionary: state.dictionary,
    snippets: state.snippets,
    autoCleanup: state.autoCleanup,
    toneAdapt: state.toneAdapt,
    autoGreeting: state.autoGreeting,
  });

  let finalText = local.cleaned;
  let usedLlm = false;

  if (!isSample && state.llmProvider !== "none" && state.llmApiKey) {
    try {
      setEngineStatus("Polishing with LLM…", "processing");
      const llmOut = await refineWithLLM(rawText, {
        provider: state.llmProvider,
        apiKey: state.llmApiKey,
        appId,
        language: lang,
        dictionary: state.dictionary,
      });
      if (llmOut) {
        finalText = llmOut;
        usedLlm = true;
      }
    } catch (err) {
      toast(`LLM fallback to local cleanup (${err.message})`);
    }
  }

  lastPipelineResult = { ...local, cleaned: finalText, lang, appId, usedLlm };

  // Insert directly into the active text box at cursor
  insertAtCursor($("editorTextarea"), finalText);

  // On native Android, also insert directly into the focused input across any app (with clipboard fallback)
  let nativeResult = null;
  if (!isSample && isNativeAndroid() && pendingSystemBubbleInsert) {
    pendingSystemBubbleInsert = false;
    nativeResult = await autoInsertSystemText(finalText);
  }

  // Auto-copy to clipboard for universal paste into Gmail/WhatsApp/VS Code
  if (state.autoCopy && navigator.clipboard?.writeText && !(nativeResult && nativeResult.copied)) {
    navigator.clipboard.writeText(finalText).catch(() => {});
  }

  // Render Before/After diff card
  renderDiffCard(lastPipelineResult);

  // Log to history
  state.history.unshift({
    id: uid("h"),
    ts: Date.now(),
    appId,
    lang: lang || "en",
    raw: local.raw,
    cleaned: finalText,
    fillersRemoved: local.stats.fillersRemoved,
    corrections: local.stats.corrections,
    dictionaryHits: local.stats.dictionaryHits,
    snippetsExpanded: local.stats.snippetsExpanded,
    isSample,
  });
  if (state.history.length > 200) state.history.length = 200;
  saveState(state);
  renderHistory();

  if (nativeResult?.inserted) {
    setEngineStatus("Ready · Auto-typed", "ready");
    toast("Inserted into active app");
  } else if (nativeResult?.copied) {
    setEngineStatus("Ready · Copied", "ready");
    toast("Copied!");
  } else {
    setEngineStatus("Ready · Inserted & copied", "ready");
    toast(state.autoCopy ? "Inserted at cursor & copied to clipboard" : "Inserted at cursor");
  }
}

function renderDiffCard(res) {
  if (!res) {
    $("diffCard").hidden = true;
    return;
  }
  $("diffCard").hidden = false;
  $("diffRaw").textContent = res.raw;
  $("diffClean").textContent = res.cleaned;
  const app = TARGET_APPS.find((a) => a.id === res.appId) || TARGET_APPS[0];
  $("diffCleanLabel").textContent = `${app.name} (${app.tone})${res.usedLlm ? " · LLM polished" : " · Local Flow engine"}`;
  const chips = [];
  if (res.stats.fillersRemoved) chips.push(`<span class="stat-chip good">${res.stats.fillersRemoved} filler${res.stats.fillersRemoved > 1 ? "s" : ""} removed</span>`);
  if (res.stats.corrections) chips.push(`<span class="stat-chip warm">${res.stats.corrections} self-correction${res.stats.corrections > 1 ? "s" : ""}</span>`);
  if (res.stats.dictionaryHits) chips.push(`<span class="stat-chip good">${res.stats.dictionaryHits} dictionary fix</span>`);
  if (res.stats.snippetsExpanded.length) chips.push(`<span class="stat-chip good">Snippet: ${esc(res.stats.snippetsExpanded.join(", "))}</span>`);
  if (res.stats.commands) chips.push(`<span class="stat-chip">${res.stats.commands} voice command${res.stats.commands > 1 ? "s" : ""}</span>`);
  if (!chips.length) chips.push(`<span class="stat-chip">Formatted &amp; toned</span>`);
  $("diffBadges").innerHTML = chips.join("");
}

// ---------- Toggle Dictation ----------
async function toggleDictation(forNote = false) {
  if (engine.recording) {
    engine.stopRecording();
    return;
  }
  noteRecordingActive = forNote;
  if (forNote) {
    noteStartTs = Date.now();
    $("noteRecordBtn").textContent = "Stop recording";
    $("noteRecordBtn").classList.add("btn-danger");
  }
  try {
    engine.whisperMode = state.whisperMode;
    engine.whisperGain = state.whisperGain;
    engine.rawMic = state.rawMic;
    await engine.startRecording({
      modelIndex: state.model,
      lang: state.lang,
    });
  } catch (err) {
    noteRecordingActive = false;
    $("noteRecordBtn").textContent = "Start recording";
    $("noteRecordBtn").classList.remove("btn-danger");
    toast(err.message || "Microphone unavailable");
    setEngineStatus("Mic error", "error");
  }
}

// ---------- Navigation Tabs ----------
function switchView(viewId, focusTab = false) {
  activeView = viewId;
  document.querySelectorAll('[role="tab"]').forEach((tab) => {
    const selected = tab.dataset.view === viewId;
    tab.setAttribute("aria-selected", String(selected));
    if (selected && focusTab) tab.focus();
  });
  document.querySelectorAll('[role="tabpanel"]').forEach((panel) => {
    const match = panel.id === `view-${viewId}`;
    if (match) {
      panel.removeAttribute("hidden");
      panel.setAttribute("tabindex", "0");
    } else {
      panel.setAttribute("hidden", "until-found");
      panel.removeAttribute("tabindex");
    }
  });
}

function setupTabs() {
  const tabs = [...document.querySelectorAll('[role="tab"]')];
  tabs.forEach((tab, idx) => {
    tab.addEventListener("click", () => switchView(tab.dataset.view));
    tab.addEventListener("keydown", (e) => {
      if (e.key === "ArrowRight") {
        e.preventDefault();
        switchView(tabs[(idx + 1) % tabs.length].dataset.view, true);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        switchView(tabs[(idx - 1 + tabs.length) % tabs.length].dataset.view, true);
      }
    });
  });
  document.querySelectorAll('[role="tabpanel"]').forEach((panel) => {
    panel.addEventListener("beforematch", () => {
      const id = panel.id.replace("view-", "");
      switchView(id);
    });
  });
}

// ---------- Target App Switcher ----------
function renderAppSwitcher() {
  $("appSwitcher").innerHTML = TARGET_APPS.map(
    (app) => `<button type="button" class="app-chip" data-app="${app.id}" aria-pressed="${app.id === state.targetApp}">
      <span>${esc(app.name)}</span>
      <span class="app-chip-tone">${esc(app.tone)}</span>
    </button>`
  ).join("");
  $("appSwitcher").querySelectorAll(".app-chip").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.targetApp = btn.dataset.app;
      saveState(state);
      applyTargetApp();
    });
  });
  applyTargetApp();
}

function applyTargetApp() {
  const app = TARGET_APPS.find((a) => a.id === state.targetApp) || TARGET_APPS[0];
  $("appSwitcher").querySelectorAll(".app-chip").forEach((btn) => {
    btn.setAttribute("aria-pressed", String(btn.dataset.app === app.id));
  });
  $("composerCard").dataset.app = app.id;
  $("composerAppName").textContent = app.name;
  $("composerToneTag").textContent = app.tone;
  $("composerHint").textContent = app.hint;
  $("editorTextarea").placeholder = app.placeholder;
  $("emailMeta").hidden = app.id !== "gmail";
  $("waThread").hidden = app.id !== "whatsapp";
  updateBubbleMeta();
}

function renderSamplePills() {
  $("samplePills").innerHTML = SAMPLE_UTTERANCES.map(
    (s, i) => `<button type="button" class="sample-pill" data-idx="${i}">Try: ${esc(s.label)}</button>`
  ).join("");
  $("samplePills").querySelectorAll(".sample-pill").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const sample = SAMPLE_UTTERANCES[Number(btn.dataset.idx)];
      state.targetApp = sample.appId;
      saveState(state);
      applyTargetApp();
      const ed = $("editorTextarea");
      if (ed.value.trim()) {
        ed.value = ed.value.trimEnd() + "\n\n";
        ed.setSelectionRange(ed.value.length, ed.value.length);
      }
      await commitDictation(sample.raw, sample.lang, sample.appId, true);
    });
  });
}

// ---------- Model & Language selects ----------
function populateModelSelects() {
  const sel = $("modelSelect");
  const keep = state.model;
  sel.innerHTML = `<option value="auto">Auto-detect</option>`;
  engine.MODELS.forEach((m, i) => {
    sel.insertAdjacentHTML("beforeend", `<option value="${i}">${esc(m.name)}</option>`);
  });
  sel.value = keep;
  engine.selectedModel = sel.value;
  syncLangSelect();
}

function syncLangSelect() {
  const isAuto = $("modelSelect").value === "auto";
  $("langSelectRow").hidden = isAuto;
  if (isAuto) return;
  const M = engine.MODELS[Number($("modelSelect").value)];
  if (!M) return;
  $("langSelect").innerHTML = M.langs
    .map((l) => `<option value="${l}">${esc(engine.langName(l))}</option>`)
    .join("");
  if (M.langs.includes(state.lang)) $("langSelect").value = state.lang;
  else {
    state.lang = M.langs[0];
    $("langSelect").value = state.lang;
  }
  engine.selectedLang = state.lang;
  updateBubbleMeta();
}

// ---------- Notetaker ----------
function getActiveNote() {
  return state.notes.find((n) => n.id === activeNoteId) || state.notes[0] || null;
}

async function commitMeetingSegment(rawText, lang) {
  const note = getActiveNote();
  if (!note) return;
  const local = processTranscriptLocal(rawText, {
    appId: "docs",
    dictionary: state.dictionary,
    snippets: state.snippets,
    autoCleanup: state.autoCleanup,
    toneAdapt: true,
  });
  const elapsed = noteStartTs ? Math.round((Date.now() - noteStartTs) / 1000) : note.segments.length * 20;
  note.segments.push({
    id: uid("seg"),
    speaker: activeSpeaker || "You",
    time: elapsed,
    timeLabel: formatTime(elapsed),
    text: local.cleaned,
  });
  note.lang = lang || note.lang;
  saveState(state);
  renderNotetaker();
}

function renderNotetaker() {
  $("notesList").innerHTML = state.notes
    .map(
      (n) => `<button type="button" class="note-item ${n.id === activeNoteId ? "active" : ""}" data-id="${n.id}">
        <strong>${esc(n.title)}</strong>
        <small>${n.segments.length} turns · ${new Date(n.createdAt).toLocaleDateString()}${n.isSample ? " · Sample" : ""}</small>
      </button>`
    )
    .join("");
  $("notesList").querySelectorAll(".note-item").forEach((btn) => {
    btn.addEventListener("click", () => {
      activeNoteId = btn.dataset.id;
      const n = getActiveNote();
      if (n && !n.speakers.includes(activeSpeaker)) activeSpeaker = n.speakers[0] || "You";
      renderNotetaker();
    });
  });

  const note = getActiveNote();
  if (!note) {
    $("noteEditorCard").innerHTML = `<div class="empty-state">Create a new note to start recording meetings without bots.</div>`;
    return;
  }

  $("noteTitleInput").value = note.title;
  $("speakerStrip").innerHTML =
    `<span style="font-size:12px;color:var(--muted);font-weight:600">Active speaker:</span>` +
    note.speakers
      .map(
        (sp) => `<button type="button" class="speaker-chip ${sp === activeSpeaker ? "active" : ""}" data-sp="${esc(sp)}">${esc(sp)}</button>`
      )
      .join("") +
    `<button type="button" class="btn btn-sm btn-ghost" id="addSpeakerBtn">+ Speaker</button>`;

  $("speakerStrip").querySelectorAll(".speaker-chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      activeSpeaker = chip.dataset.sp;
      renderNotetaker();
    });
  });
  const addSp = $("addSpeakerBtn");
  if (addSp) {
    addSp.addEventListener("click", () => {
      const name = prompt("Add speaker name:", `Speaker ${note.speakers.length + 1}`);
      if (!name?.trim()) return;
      if (!note.speakers.includes(name.trim())) note.speakers.push(name.trim());
      activeSpeaker = name.trim();
      saveState(state);
      renderNotetaker();
    });
  }

  const segEl = $("segmentList");
  if (!note.segments.length) {
    segEl.innerHTML = `<div class="empty-state">No transcript yet. Click "Start recording" or add a turn below.</div>`;
  } else {
    segEl.innerHTML = note.segments
      .map(
        (s) => `<div class="segment-row">
          <div class="seg-meta">
            <button type="button" class="seg-speaker" data-seg="${s.id}" title="Click to cycle speaker">${esc(s.speaker)}</button>
            <span class="seg-time">${esc(s.timeLabel || formatTime(s.time || 0))}</span>
          </div>
          <p class="seg-text">${esc(s.text)}</p>
        </div>`
      )
      .join("");
    segEl.querySelectorAll(".seg-speaker").forEach((btn) => {
      btn.addEventListener("click", () => {
        const seg = note.segments.find((x) => x.id === btn.dataset.seg);
        if (!seg) return;
        const idx = note.speakers.indexOf(seg.speaker);
        seg.speaker = note.speakers[(idx + 1) % note.speakers.length];
        saveState(state);
        renderNotetaker();
      });
    });
  }

  const sumWrap = $("noteSummaryWrap");
  if (!note.summary) {
    sumWrap.hidden = true;
  } else {
    const sum = note.summary;
    sumWrap.hidden = false;
    sumWrap.innerHTML = `
      <div>
        <h4>Meeting Overview</h4>
        <p style="margin:0;font-size:14px">${esc(sum.overview)}</p>
      </div>
      <div class="summary-cols">
        <div>
          <h4>Key Highlights</h4>
          <ul>${(sum.highlights.length ? sum.highlights : ["No highlights yet."]).map((h) => `<li>${esc(h)}</li>`).join("")}</ul>
        </div>
        <div>
          <h4>Action Items</h4>
          <ul>${(sum.actionItems.length ? sum.actionItems : [{ speaker: "", text: "No explicit action items detected." }]).map((a) => `<li>${a.speaker ? `<strong>${esc(a.speaker)}:</strong> ` : ""}${esc(a.text)}</li>`).join("")}</ul>
        </div>
      </div>
      ${sum.topics.length ? `<div><h4>Topics</h4><div class="topic-pills">${sum.topics.map((t) => `<span class="topic-pill">${esc(t)}</span>`).join("")}</div></div>` : ""}
      ${sum.speakerStats.length ? `<div><h4>Speaker Share</h4><div style="display:flex;gap:12px;flex-wrap:wrap;font-size:12.5px">${sum.speakerStats.map((st) => `<span><strong>${esc(st.speaker)}</strong> ${st.share}% (${st.words}w)</span>`).join("")}</div></div>` : ""}
    `;
  }
}

// ---------- Dictionary & Snippets ----------
function renderDictionary() {
  const dictEl = $("dictList");
  if (!state.dictionary.length) {
    dictEl.innerHTML = `<div class="empty-state">No custom words yet.</div>`;
  } else {
    dictEl.innerHTML = state.dictionary
      .map(
        (d) => `<div class="list-row">
          <div class="list-row-main">
            <strong>${esc(d.term)}</strong>
            <small>${d.alias ? `Replaces "${esc(d.alias)}"` : "Preserves exact casing"}</small>
          </div>
          <div style="display:flex;align-items:center;gap:8px">
            <label class="switch" title="Enable/disable">
              <input type="checkbox" data-dict-toggle="${d.id}" ${d.enabled ? "checked" : ""}>
              <span class="switch-track"></span>
            </label>
            <button type="button" class="btn btn-sm btn-ghost" data-dict-del="${d.id}" aria-label="Delete ${esc(d.term)}">✕</button>
          </div>
        </div>`
      )
      .join("");
    dictEl.querySelectorAll("[data-dict-toggle]").forEach((inp) => {
      inp.addEventListener("change", () => {
        const item = state.dictionary.find((x) => x.id === inp.dataset.dictToggle);
        if (item) {
          item.enabled = inp.checked;
          saveState(state);
        }
      });
    });
    dictEl.querySelectorAll("[data-dict-del]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.dictionary = state.dictionary.filter((x) => x.id !== btn.dataset.dictDel);
        saveState(state);
        renderDictionary();
      });
    });
  }

  const snipEl = $("snippetList");
  if (!state.snippets.length) {
    snipEl.innerHTML = `<div class="empty-state">No voice snippets yet.</div>`;
  } else {
    snipEl.innerHTML = state.snippets
      .map(
        (s) => `<div class="list-row">
          <div class="list-row-main">
            <strong>"${esc(s.trigger)}" <span class="code-tag">${esc(s.category || "Snippet")}</span></strong>
            <p>${esc(s.expansion)}</p>
          </div>
          <div style="display:flex;align-items:center;gap:8px">
            <label class="switch" title="Enable/disable">
              <input type="checkbox" data-snip-toggle="${s.id}" ${s.enabled ? "checked" : ""}>
              <span class="switch-track"></span>
            </label>
            <button type="button" class="btn btn-sm btn-ghost" data-snip-del="${s.id}" aria-label="Delete snippet">✕</button>
          </div>
        </div>`
      )
      .join("");
    snipEl.querySelectorAll("[data-snip-toggle]").forEach((inp) => {
      inp.addEventListener("change", () => {
        const item = state.snippets.find((x) => x.id === inp.dataset.snipToggle);
        if (item) {
          item.enabled = inp.checked;
          saveState(state);
        }
      });
    });
    snipEl.querySelectorAll("[data-snip-del]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.snippets = state.snippets.filter((x) => x.id !== btn.dataset.snipDel);
        saveState(state);
        renderDictionary();
      });
    });
  }
}

// ---------- Languages Hub ----------
function renderLanguages() {
  const q = $("langSearchInput").value.trim().toLowerCase();
  const grid = $("langGrid");
  if (!engine.MODELS.length) {
    grid.innerHTML = `<div class="empty-state">Loading language packs…</div>`;
    return;
  }

  const filtered = engine.MODELS.map((m, idx) => ({ m, idx })).filter(({ m }) => {
    if (langFilterGroup === "indic" && !INDIC_FILES.has(m.file)) return false;
    if (langFilterGroup === "europe" && !EUROPE_FILES.has(m.file)) return false;
    if (langFilterGroup === "asia" && (EUROPE_FILES.has(m.file) || INDIC_FILES.has(m.file))) return false;
    if (langFilterGroup === "loaded" && !engine.loaded[m.file]) return false;
    if (!q) return true;
    const hay = `${m.name} ${m.file} ${m.langs.join(" ")} ${m.langs.map((l) => engine.langName(l)).join(" ")}`.toLowerCase();
    return hay.includes(q);
  });

  if (!filtered.length) {
    grid.innerHTML = `<div class="empty-state">No language packs match your filter.</div>`;
    return;
  }

  grid.innerHTML = filtered
    .map(({ m, idx }) => {
      const isLoaded = Boolean(engine.loaded[m.file]);
      return `<div class="lang-card">
        <div>
          <div class="lang-card-top">
            <h3>${esc(m.name)}</h3>
            <span class="stat-chip ${isLoaded ? "good" : ""}">${isLoaded ? "Loaded" : `${m.mb} MB`}</span>
          </div>
          <div class="lang-codes" style="margin-top:8px">
            ${m.langs.slice(0, 8).map((l) => `<span class="code-tag">${esc(l)}</span>`).join("")}
            ${m.langs.length > 8 ? `<span class="code-tag">+${m.langs.length - 8}</span>` : ""}
          </div>
        </div>
        <div class="lang-card-foot">
          <span class="mono">${esc(m.file)}</span>
          <div style="display:flex;gap:6px">
            <button type="button" class="btn btn-sm" data-use-model="${idx}">Use</button>
            <button type="button" class="btn btn-sm ${isLoaded ? "btn-ghost" : "btn-primary"}" data-preload-model="${idx}" ${isLoaded ? "disabled" : ""}>${isLoaded ? "Ready" : "Preload"}</button>
          </div>
        </div>
      </div>`;
    })
    .join("");

  grid.querySelectorAll("[data-use-model]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.model = btn.dataset.useModel;
      engine.selectedModel = state.model;
      $("modelSelect").value = state.model;
      syncLangSelect();
      saveState(state);
      switchView("dictate");
      toast(`Selected ${engine.MODELS[Number(state.model)].name}`);
    });
  });
  grid.querySelectorAll("[data-preload-model]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      btn.textContent = "Loading…";
      await engine.getModel(Number(btn.dataset.preloadModel));
      renderLanguages();
    });
  });
}

// ---------- History ----------
function renderHistory() {
  const q = $("historySearchInput").value.trim().toLowerCase();
  const totalWords = state.history.reduce((s, h) => s + (h.cleaned ? h.cleaned.trim().split(/\s+/).length : 0), 0);
  const totalFillers = state.history.reduce((s, h) => s + (h.fillersRemoved || 0), 0);
  const totalCorr = state.history.reduce((s, h) => s + (h.corrections || 0), 0);
  const minsSaved = ((totalWords / 40) - (totalWords / 140)).toFixed(1);

  $("historyStats").innerHTML = `
    <div class="stat-card"><span>Words dictated</span><strong>${totalWords}</strong></div>
    <div class="stat-card"><span>Fillers removed</span><strong>${totalFillers}</strong></div>
    <div class="stat-card"><span>Self-corrections</span><strong>${totalCorr}</strong></div>
    <div class="stat-card"><span>Est. min saved</span><strong>${Math.max(0, Number(minsSaved))}</strong></div>
  `;

  const items = state.history.filter((h) => {
    if (!q) return true;
    return `${h.cleaned} ${h.raw} ${h.appId} ${h.lang}`.toLowerCase().includes(q);
  });

  const list = $("historyList");
  if (!items.length) {
    list.innerHTML = `<div class="empty-state">No dictations recorded yet.</div>`;
    return;
  }

  list.innerHTML = items
    .map((h) => {
      const app = TARGET_APPS.find((a) => a.id === h.appId) || TARGET_APPS[0];
      return `<div class="list-row">
        <div class="list-row-main" style="flex:1">
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:2px">
            <span class="tone-tag">${esc(app.name)}</span>
            <span class="code-tag">${esc((h.lang || "en").toUpperCase())}</span>
            <small>${new Date(h.ts).toLocaleString()}${h.isSample ? " · Sample" : ""}</small>
          </div>
          <strong style="font-weight:500">${esc(h.cleaned)}</strong>
          <small>Raw: ${esc(h.raw)}</small>
        </div>
        <div style="display:flex;gap:6px;flex-shrink:0">
          <button type="button" class="btn btn-sm" data-hist-copy="${h.id}">Copy</button>
          <button type="button" class="btn btn-sm" data-hist-insert="${h.id}">Insert</button>
          <button type="button" class="btn btn-sm btn-ghost" data-hist-del="${h.id}">✕</button>
        </div>
      </div>`;
    })
    .join("");

  list.querySelectorAll("[data-hist-copy]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const h = state.history.find((x) => x.id === btn.dataset.histCopy);
      if (h) navigator.clipboard?.writeText(h.cleaned).then(() => toast("Copied"));
    });
  });
  list.querySelectorAll("[data-hist-insert]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const h = state.history.find((x) => x.id === btn.dataset.histInsert);
      if (h) {
        switchView("dictate");
        insertAtCursor($("editorTextarea"), h.cleaned);
      }
    });
  });
  list.querySelectorAll("[data-hist-del]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.history = state.history.filter((x) => x.id !== btn.dataset.histDel);
      saveState(state);
      renderHistory();
    });
  });
}

// ---------- Diagnostics ----------
function renderDiagnostics(info) {
  const threads = info?.threads || engine.actualThreads || 1;
  const iso = Boolean(self.crossOriginIsolated);
  const loadedCount = Object.keys(engine.loaded).length;
  $("diagnosticsGrid").innerHTML = `
    <div class="stat-card"><span>COOP / COEP</span><strong>${iso ? "Isolated" : "Standard"}</strong></div>
    <div class="stat-card"><span>WASM Threads</span><strong>${threads}</strong></div>
    <div class="stat-card"><span>Model Packs</span><strong>${engine.MODELS.length || 37}</strong></div>
    <div class="stat-card"><span>Loaded in RAM</span><strong>${loadedCount}</strong></div>
  `;
}

// ---------- Draggable Floating Flow Bubble ----------
function setupDraggableBubble() {
  const bubble = $("flowBubble");
  let dragging = false;
  let moved = false;
  let startX = 0, startY = 0, origLeft = 0, origTop = 0;

  bubble.addEventListener("pointerdown", (e) => {
    if (e.target.closest("button")) return;
    dragging = true;
    moved = false;
    const rect = bubble.getBoundingClientRect();
    startX = e.clientX;
    startY = e.clientY;
    origLeft = rect.left;
    origTop = rect.top;
    bubble.classList.add("dragging");
    bubble.setPointerCapture(e.pointerId);
  });

  bubble.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;
    if (Math.abs(dx) > 4 || Math.abs(dy) > 4) moved = true;
    const rect = bubble.getBoundingClientRect();
    const x = Math.max(8, Math.min(window.innerWidth - rect.width - 8, origLeft + dx));
    const y = Math.max(72, Math.min(window.innerHeight - rect.height - 8, origTop + dy));
    bubble.style.left = `${x}px`;
    bubble.style.top = `${y}px`;
    bubble.style.bottom = "auto";
    bubble.style.transform = "none";
  });

  bubble.addEventListener("pointerup", () => {
    dragging = false;
    bubble.classList.remove("dragging");
    void moved;
  });
}

// ---------- Accessible Dialog (Modern Web Guidance) ----------
function setupGuideDialog() {
  const dialog = $("guideDialog");

  function canTransitionDisplay() {
    if (!window.CSS?.supports?.("transition-behavior", "allow-discrete") || !document.body) return false;
    const probe = document.createElement("div");
    probe.style.cssText = "transition: display 1s allow-discrete !important; display: block;";
    document.body.appendChild(probe);
    getComputedStyle(probe).display;
    probe.style.display = "none";
    const ok = getComputedStyle(probe).display === "block";
    probe.remove();
    return ok;
  }

  async function closeTopLayer(el) {
    const canExit = window.CSS?.supports?.("overlay", "auto") && canTransitionDisplay();
    if (!canExit) {
      el.setAttribute("data-closing", "");
      const anims = el.getAnimations({ subtree: true });
      if (anims.length) {
        await Promise.race([
          Promise.allSettled(anims.map((a) => a.finished)),
          new Promise((r) => setTimeout(r, 400)),
        ]);
      }
      if (!el.hasAttribute("data-closing")) return;
      el.removeAttribute("data-closing");
    }
    el.close();
  }

  if (!("closedBy" in HTMLDialogElement.prototype)) {
    dialog.addEventListener("click", (ev) => {
      if (ev.target !== dialog) return;
      const r = dialog.getBoundingClientRect();
      const inside = r.top <= ev.clientY && ev.clientY <= r.top + r.height && r.left <= ev.clientX && ev.clientX <= r.left + r.width;
      if (!inside) closeTopLayer(dialog);
    });
  }

  dialog.addEventListener("cancel", (ev) => {
    ev.preventDefault();
    closeTopLayer(dialog);
  });

  function renderSlide() {
    const s = ONBOARD_SLIDES[onboardStep];
    $("onboardSlide").innerHTML = `<h3 style="margin:0;font-size:18px">${esc(s.title)}</h3><p style="margin:0;font-size:14px;color:var(--ink-secondary);line-height:1.6">${esc(s.body)}</p>`;
    $("onboardDots").innerHTML = ONBOARD_SLIDES.map((_, i) => `<span class="${i === onboardStep ? "active" : ""}"></span>`).join("");
    $("onboardPrevBtn").disabled = onboardStep === 0;
    $("onboardNextBtn").textContent = onboardStep === ONBOARD_SLIDES.length - 1 ? "Done" : "Next";
  }

  $("openGuideBtn").addEventListener("click", () => {
    renderSlide();
    dialog.showModal();
  });
  $("closeGuideBtn").addEventListener("click", () => closeTopLayer(dialog));
  $("onboardPrevBtn").addEventListener("click", () => {
    if (onboardStep > 0) onboardStep--;
    renderSlide();
  });
  $("onboardNextBtn").addEventListener("click", () => {
    if (onboardStep < ONBOARD_SLIDES.length - 1) {
      onboardStep++;
      renderSlide();
    } else {
      closeTopLayer(dialog);
    }
  });
}

// ---------- Keyboard Shortcut (Push-to-Talk & Toggle) ----------
function updateShortcutHint() {
  const isTouch = window.innerWidth <= 720 || /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || "");
  if (isTouch) {
    $("shortcutHint").textContent = "Tap Dictate below (or Start dictation) to speak";
    $("modeSubLabel").textContent = "Tap to start/stop";
    return;
  }
  const k = state.shortcutKey;
  $("shortcutHint").innerHTML =
    state.shortcutMode === "hold"
      ? `Hold <kbd>${esc(k)}</kbd> to talk · Release to insert · <kbd>Esc</kbd> to cancel`
      : `Press <kbd>${esc(k)}</kbd> to toggle mic · <kbd>Esc</kbd> to cancel`;
  $("modeSubLabel").textContent = state.shortcutMode === "hold" ? "Hold key or click" : "Tap to start/stop";
}

function setupShortcuts() {
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && engine.recording) {
      engine.cancelRecording();
      shortcutHeld = false;
      toast("Dictation cancelled");
      return;
    }
    const isMatch = e.key === state.shortcutKey;
    if (!isMatch || e.repeat) return;
    const tag = document.activeElement?.tagName;
    if (tag === "SELECT") return;
    if (state.shortcutMode === "hold") {
      if (!shortcutHeld && !engine.recording) {
        shortcutHeld = true;
        toggleDictation(activeView === "notetaker");
      }
    } else {
      toggleDictation(activeView === "notetaker");
    }
  });

  window.addEventListener("keyup", (e) => {
    if (state.shortcutMode === "hold" && shortcutHeld && e.key === state.shortcutKey) {
      shortcutHeld = false;
      if (engine.recording) engine.stopRecording();
    }
  });
}

// ---------- Bind UI Controls ----------
function syncControlsFromState() {
  $("shortcutModeSelect").value = state.shortcutMode;
  $("whisperToggle").checked = state.whisperMode;
  $("whisperGainRow").hidden = !state.whisperMode;
  $("whisperGainSlider").value = state.whisperGain;
  $("whisperGainLabel").textContent = `${Number(state.whisperGain).toFixed(1)}×`;
  $("autoCleanupToggle").checked = state.autoCleanup;
  $("toneAdaptToggle").checked = state.toneAdapt;
  $("autoCopyToggle").checked = state.autoCopy;
  $("settingShortcutKey").value = state.shortcutKey;
  $("settingRawMic").checked = state.rawMic;
  $("settingAutoGreeting").checked = state.autoGreeting;
  $("settingBubbleVisible").checked = state.bubbleVisible;
  $("flowBubble").hidden = !state.bubbleVisible;
  $("settingLlmProvider").value = state.llmProvider;
  $("settingLlmKey").value = state.llmApiKey;
  updateShortcutHint();
}

function bindEvents() {
  $("themeBtn").addEventListener("click", () => applyTheme(state.theme === "dark" ? "light" : "dark"));
  $("enginePill").addEventListener("click", () => {
    if (engine.initError) {
      showEngineErrorBanner(engine.initError);
      toast(engine.initError);
    } else {
      switchView("settings");
      toast($("enginePill").title || "Engine status");
    }
  });
  $("retryEngineBtn").addEventListener("click", () => {
    showEngineErrorBanner(null);
    engine.init({ forceSingleThread: engine.safeMode }).catch((err) => showEngineErrorBanner(err.message));
  });
  $("safeModeBtn").addEventListener("click", () => {
    showEngineErrorBanner(null);
    toast("Restarting voice engine in safe mode…");
    engine.init({ forceSingleThread: true }).catch((err) => showEngineErrorBanner(err.message));
  });
  $("headerRecordBtn").addEventListener("click", () => toggleDictation(false));
  $("bubbleMicBtn").addEventListener("click", () => toggleDictation(activeView === "notetaker"));
  $("bubbleCancelBtn").addEventListener("click", () => engine.cancelRecording());

  $("copyEditorBtn").addEventListener("click", () => {
    const val = $("editorTextarea").value;
    if (!val) return toast("Nothing to copy yet");
    navigator.clipboard?.writeText(val).then(() => toast("Copied to clipboard"));
  });
  $("clearEditorBtn").addEventListener("click", () => {
    $("editorTextarea").value = "";
    lastPipelineResult = null;
    $("diffCard").hidden = true;
    $("learnBanner").hidden = true;
    updateWordCount();
  });

  $("editorTextarea").addEventListener("input", () => {
    updateWordCount();
    // Detect quick manual correction for dictionary learning
    if (lastCommittedRange) {
      const val = $("editorTextarea").value;
      const slice = val.slice(lastCommittedRange.start, lastCommittedRange.end + 12).split(/\n/)[0];
      const suggestion = detectDictionarySuggestion(lastCommittedRange.text, slice.slice(0, lastCommittedRange.text.length + 6).trim());
      if (suggestion) {
        pendingLearn = suggestion;
        $("learnText").innerHTML = `Learn spelling: replace <strong>"${esc(suggestion.alias)}"</strong> with <strong>"${esc(suggestion.term)}"</strong>?`;
        $("learnBanner").hidden = false;
      }
    }
  });
  $("learnAddBtn").addEventListener("click", () => {
    if (!pendingLearn) return;
    state.dictionary.unshift({ id: uid("d"), term: pendingLearn.term, alias: pendingLearn.alias, enabled: true });
    saveState(state);
    renderDictionary();
    $("learnBanner").hidden = true;
    pendingLearn = null;
    toast("Added to Custom Dictionary");
  });
  $("learnDismissBtn").addEventListener("click", () => {
    $("learnBanner").hidden = true;
    pendingLearn = null;
  });

  $("revertRawBtn").addEventListener("click", () => {
    if (!lastPipelineResult) return;
    const ed = $("editorTextarea");
    if (ed.value.includes(lastPipelineResult.cleaned)) {
      ed.value = ed.value.replace(lastPipelineResult.cleaned, lastPipelineResult.raw);
    } else {
      ed.value = lastPipelineResult.raw;
    }
    updateWordCount();
    toast("Reverted to raw transcript");
  });
  $("recleanBtn").addEventListener("click", () => {
    if (!lastPipelineResult) return;
    const res = processTranscriptLocal(lastPipelineResult.raw, {
      appId: state.targetApp,
      dictionary: state.dictionary,
      snippets: state.snippets,
      autoCleanup: state.autoCleanup,
      toneAdapt: state.toneAdapt,
      autoGreeting: state.autoGreeting,
    });
    const ed = $("editorTextarea");
    if (ed.value.includes(lastPipelineResult.cleaned)) {
      ed.value = ed.value.replace(lastPipelineResult.cleaned, res.cleaned);
    }
    lastPipelineResult = { ...res, lang: lastPipelineResult.lang, appId: state.targetApp };
    renderDiffCard(lastPipelineResult);
    updateWordCount();
    toast("Re-ran Flow cleanup");
  });

  $("saveWavBtn").addEventListener("click", () => {
    if (!lastWavBlob) return;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(lastWavBlob);
    a.download = `swartype-${new Date().toISOString().slice(0, 19).replace(/[T:]/g, "-")}.wav`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });

  $("modelSelect").addEventListener("change", () => {
    state.model = $("modelSelect").value;
    engine.selectedModel = state.model;
    syncLangSelect();
    saveState(state);
    updateBubbleMeta();
  });
  $("langSelect").addEventListener("change", () => {
    state.lang = $("langSelect").value;
    engine.selectedLang = state.lang;
    saveState(state);
    updateBubbleMeta();
  });
  $("shortcutModeSelect").addEventListener("change", () => {
    state.shortcutMode = $("shortcutModeSelect").value;
    saveState(state);
    updateShortcutHint();
  });
  $("whisperToggle").addEventListener("change", () => {
    state.whisperMode = $("whisperToggle").checked;
    engine.whisperMode = state.whisperMode;
    $("whisperGainRow").hidden = !state.whisperMode;
    saveState(state);
    updateBubbleMeta();
  });
  $("whisperGainSlider").addEventListener("input", () => {
    state.whisperGain = Number($("whisperGainSlider").value);
    engine.whisperGain = state.whisperGain;
    $("whisperGainLabel").textContent = `${state.whisperGain.toFixed(1)}×`;
    saveState(state);
  });
  $("autoCleanupToggle").addEventListener("change", () => {
    state.autoCleanup = $("autoCleanupToggle").checked;
    saveState(state);
  });
  $("toneAdaptToggle").addEventListener("change", () => {
    state.toneAdapt = $("toneAdaptToggle").checked;
    saveState(state);
  });
  $("autoCopyToggle").addEventListener("change", () => {
    state.autoCopy = $("autoCopyToggle").checked;
    saveState(state);
  });

  // File drop & pick
  const dz = $("fileDropzone");
  const handleFile = async (file) => {
    if (!file) return;
    if (lastAudioUrl) URL.revokeObjectURL(lastAudioUrl);
    lastAudioUrl = URL.createObjectURL(file);
    try {
      await engine.transcribeFile(file);
    } catch (err) {
      toast(err.message);
    }
  };
  $("fileInput").addEventListener("change", (e) => handleFile(e.target.files[0]));
  dz.addEventListener("dragover", (e) => {
    e.preventDefault();
    dz.classList.add("dragover");
  });
  dz.addEventListener("dragleave", () => dz.classList.remove("dragover"));
  dz.addEventListener("drop", (e) => {
    e.preventDefault();
    dz.classList.remove("dragover");
    handleFile(e.dataTransfer.files[0]);
  });

  // Playback word sync
  $("wordStream").addEventListener("click", (ev) => {
    const tok = ev.target.closest(".w-tok.click");
    if (!tok) return;
    const pl = $("audioPlayer");
    pl.currentTime = Number(tok.dataset.t);
    pl.play().catch(() => {});
  });
  $("audioPlayer").addEventListener("timeupdate", () => {
    const t = $("audioPlayer").currentTime;
    let cur = null;
    $("wordStream").querySelectorAll(".w-tok.click").forEach((el) => {
      el.classList.remove("now");
      if (Number(el.dataset.t) <= t) cur = el;
    });
    if (cur) cur.classList.add("now");
  });

  // Notetaker events
  $("newNoteBtn").addEventListener("click", () => {
    const n = {
      id: uid("note"),
      title: `Meeting Note — ${new Date().toLocaleDateString()}`,
      createdAt: Date.now(),
      durationSec: 0,
      lang: "en",
      speakers: ["You", "Speaker 2"],
      segments: [],
      summary: null,
    };
    state.notes.unshift(n);
    activeNoteId = n.id;
    activeSpeaker = "You";
    saveState(state);
    renderNotetaker();
  });
  $("noteRecordBtn").addEventListener("click", () => toggleDictation(true));
  $("noteTitleInput").addEventListener("input", (e) => {
    const n = getActiveNote();
    if (n) {
      n.title = e.target.value;
      saveState(state);
      const item = $("notesList").querySelector(`.note-item[data-id="${n.id}"] strong`);
      if (item) item.textContent = n.title;
    }
  });
  $("addManualSegBtn").addEventListener("click", () => {
    const inp = $("manualSegInput");
    const val = inp.value.trim();
    if (!val) return;
    commitMeetingSegment(val, "en");
    inp.value = "";
  });
  $("summarizeNoteBtn").addEventListener("click", () => {
    const n = getActiveNote();
    if (!n) return;
    n.summary = summarizeMeetingLocal(n.segments, n.title);
    saveState(state);
    renderNotetaker();
    toast("Generated meeting summary & action items");
  });
  $("exportNoteBtn").addEventListener("click", () => {
    const n = getActiveNote();
    if (!n) return;
    const lines = [`# ${n.title}`, ""];
    if (n.summary) {
      lines.push(`## Summary`, n.summary.overview, "");
      if (n.summary.actionItems.length) {
        lines.push(`## Action Items`, ...n.summary.actionItems.map((a) => `- [ ] **${a.speaker}:** ${a.text}`), "");
      }
    }
    lines.push(`## Transcript`, ...n.segments.map((s) => `**${s.speaker}** (${s.timeLabel}): ${s.text}`));
    const blob = new Blob([lines.join("\n")], { type: "text/markdown" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${n.title.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "note"}.md`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
  $("deleteNoteBtn").addEventListener("click", () => {
    if (!activeNoteId) return;
    state.notes = state.notes.filter((n) => n.id !== activeNoteId);
    activeNoteId = state.notes[0]?.id || null;
    saveState(state);
    renderNotetaker();
  });

  // Dictionary & Snippets forms
  $("addDictForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const term = $("dictTermInput").value.trim();
    const alias = $("dictAliasInput").value.trim();
    if (!term) return;
    state.dictionary.unshift({ id: uid("d"), term, alias, enabled: true });
    $("dictTermInput").value = "";
    $("dictAliasInput").value = "";
    saveState(state);
    renderDictionary();
    toast(`Added "${term}"`);
  });
  $("addSnippetForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const trigger = $("snipTriggerInput").value.trim();
    const category = $("snipCatInput").value.trim() || "Custom";
    const expansion = $("snipExpansionInput").value.trim();
    if (!trigger || !expansion) return;
    state.snippets.unshift({ id: uid("s"), trigger, category, expansion, enabled: true });
    $("snipTriggerInput").value = "";
    $("snipCatInput").value = "";
    $("snipExpansionInput").value = "";
    saveState(state);
    renderDictionary();
    toast(`Saved snippet "${trigger}"`);
  });
  $("exportDictBtn").addEventListener("click", () => {
    const blob = new Blob([JSON.stringify({ dictionary: state.dictionary, snippets: state.snippets }, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "swartype-dictionary-snippets.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });

  // Languages filters
  $("langFilters").querySelectorAll(".filter-pill").forEach((pill) => {
    pill.addEventListener("click", () => {
      langFilterGroup = pill.dataset.group;
      $("langFilters").querySelectorAll(".filter-pill").forEach((p) => p.setAttribute("aria-pressed", String(p === pill)));
      renderLanguages();
    });
  });
  $("langSearchInput").addEventListener("input", renderLanguages);

  // History
  $("historySearchInput").addEventListener("input", renderHistory);
  $("clearHistoryBtn").addEventListener("click", () => {
    state.history = [];
    saveState(state);
    renderHistory();
    toast("History cleared");
  });

  // Settings
  $("settingShortcutKey").addEventListener("change", () => {
    state.shortcutKey = $("settingShortcutKey").value;
    saveState(state);
    updateShortcutHint();
  });
  $("settingRawMic").addEventListener("change", () => {
    state.rawMic = $("settingRawMic").checked;
    engine.rawMic = state.rawMic;
    saveState(state);
  });
  $("settingAutoGreeting").addEventListener("change", () => {
    state.autoGreeting = $("settingAutoGreeting").checked;
    saveState(state);
  });
  $("settingBubbleVisible").addEventListener("change", () => {
    state.bubbleVisible = $("settingBubbleVisible").checked;
    $("flowBubble").hidden = !state.bubbleVisible;
    saveState(state);
  });
  $("settingLlmProvider").addEventListener("change", () => {
    state.llmProvider = $("settingLlmProvider").value;
    saveState(state);
  });
  $("settingLlmKey").addEventListener("input", () => {
    state.llmApiKey = $("settingLlmKey").value.trim();
    saveState(state);
  });
}

// ---------- Android System-Wide Voice Overlay Bridge ----------
let pendingSystemBubbleInsert = false;
let androidSetupDismissed = false;

async function refreshNativeStatus() {
  if (!isNativeAndroid()) {
    $("androidOverlayCard").hidden = true;
    $("androidSetupBanner").hidden = true;
    return;
  }
  const s = await getNativeStatus();
  $("androidOverlayCard").hidden = false;
  $("toggleOverlayPerm").checked = Boolean(s.overlayGranted);
  $("toggleAutoTypePerm").checked = Boolean(s.accessibilityEnabled);
  $("statusOverlayText").textContent = s.overlayGranted
    ? "Allowed — bubble can appear over any app"
    : "Tap to allow bubble over WhatsApp, Gmail & Chrome";
  $("statusAutoTypeText").textContent = s.accessibilityEnabled
    ? "Enabled — spoken text inserts straight into fields"
    : "Tap to enable automatic pasting into any text box";
  $("androidCardBadge").textContent =
    s.overlayGranted && s.accessibilityEnabled ? "Ready" : "2-step setup";

  $("rowShowSystemBubble").hidden = !s.overlayGranted;
  $("toggleBubbleActive").checked = Boolean(s.overlayRunning);

  const bannerOverlayBtn = $("bannerOverlayBtn");
  const bannerAutoBtn = $("bannerAutoTypeBtn");
  bannerOverlayBtn.textContent = s.overlayGranted ? "1. Floating Bubble ✓" : "1. Allow Floating Bubble";
  bannerAutoBtn.textContent = s.accessibilityEnabled ? "2. Auto-Type ✓" : "2. Enable Auto-Type";
  $("androidSetupBanner").hidden =
    androidSetupDismissed || (s.overlayGranted && s.accessibilityEnabled);
}

function setupNativeAndroid() {
  if (!isNativeAndroid()) {
    $("androidOverlayCard").hidden = true;
    $("androidSetupBanner").hidden = true;
    return;
  }

  const openOverlay = async () => {
    await requestOverlayPermission();
    setTimeout(refreshNativeStatus, 400);
  };
  const openAutoType = async () => {
    await openAccessibilitySettings();
    setTimeout(refreshNativeStatus, 400);
  };

  $("toggleOverlayPerm").addEventListener("change", (e) => {
    e.target.checked = !e.target.checked; // reflects real OS permission state on resume
    openOverlay();
  });
  $("toggleAutoTypePerm").addEventListener("change", (e) => {
    e.target.checked = !e.target.checked;
    openAutoType();
  });
  $("toggleBubbleActive").addEventListener("change", async (e) => {
    await setFloatingBubble(e.target.checked);
    refreshNativeStatus();
  });
  $("bannerOverlayBtn").addEventListener("click", openOverlay);
  $("bannerAutoTypeBtn").addEventListener("click", openAutoType);
  $("dismissAndroidSetupBtn").addEventListener("click", () => {
    androidSetupDismissed = true;
    $("androidSetupBanner").hidden = true;
  });

  bindBubbleListeners({
    onToggle: async () => {
      if (engine.recording) {
        engine.stopRecording();
      } else {
        pendingSystemBubbleInsert = true;
        try {
          await engine.startRecording({ modelIndex: state.model, lang: state.lang });
        } catch (err) {
          pendingSystemBubbleInsert = false;
          toast(err?.message || "Could not start voice");
          updateBubbleState(false, "Speak");
        }
      }
    },
    onHoldStart: async () => {
      if (!engine.recording) {
        pendingSystemBubbleInsert = true;
        try {
          await engine.startRecording({ modelIndex: state.model, lang: state.lang });
        } catch (err) {
          pendingSystemBubbleInsert = false;
          toast(err?.message || "Could not start voice");
          updateBubbleState(false, "Speak");
        }
      }
    },
    onHoldStop: () => {
      if (engine.recording) engine.stopRecording();
    },
    onDismiss: () => {
      $("toggleBubbleActive").checked = false;
    },
  });

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) refreshNativeStatus();
  });
  window.addEventListener("focus", refreshNativeStatus);
  refreshNativeStatus();
}

// ---------- Boot ----------
function init() {
  applyTheme(state.theme);
  setupTabs();
  renderAppSwitcher();
  renderSamplePills();
  syncControlsFromState();
  renderNotetaker();
  renderDictionary();
  renderHistory();
  renderDiagnostics();
  setupDraggableBubble();
  setupGuideDialog();
  setupShortcuts();
  bindEvents();
  setupNativeAndroid();
  updateWordCount();

  engine.init().catch((err) => {
    console.error("Voice engine init failed:", err);
    showEngineErrorBanner(err.message || "Failed to initialize voice engine.");
    setEngineStatus("Engine error", "error");
  });
}

init();

if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
