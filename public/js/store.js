// Local persistent store for SwarType (browser localStorage).

const KEY = "swartype.state.v1";

const DEFAULT_STATE = {
  theme: "light",
  targetApp: "gmail",
  model: "auto",
  lang: "en",
  shortcutKey: "Alt",
  shortcutMode: "hold", // "hold" | "toggle"
  autoCleanup: true,
  toneAdapt: true,
  autoGreeting: false,
  autoCopy: true,
  whisperMode: false,
  whisperGain: 2.4,
  rawMic: !/Android|iPhone|iPad|iPod|Mobile/i.test(typeof navigator !== "undefined" ? navigator.userAgent || "" : ""),
  llmProvider: "none", // "none" | "gemini" | "openai"
  llmApiKey: "",
  bubbleVisible: true,
  onboardingSeen: false,
  dictionary: [
    { id: "d1", term: "SwarType", alias: "swar type", enabled: true },
    { id: "d2", term: "Hinglish", alias: "hinglish", enabled: true },
    { id: "d3", term: "Next.js", alias: "next js", enabled: true },
    { id: "d4", term: "VS Code", alias: "vs code", enabled: true },
  ],
  snippets: [
    {
      id: "s1",
      trigger: "my calendar link",
      expansion: "https://cal.com/your-handle/30min",
      category: "Links",
      enabled: true,
    },
    {
      id: "s2",
      trigger: "email signature",
      expansion: "\n\nBest regards,\nYour Name",
      category: "Email",
      enabled: true,
    },
    {
      id: "s3",
      trigger: "standup template",
      expansion: "Yesterday:\n• Completed core feature\n\nToday:\n• Ship review items\n\nBlockers:\n• None",
      category: "Templates",
      enabled: true,
    },
    {
      id: "s4",
      trigger: "code review prompt",
      expansion: "Review the following diff for correctness, edge cases, security risks, and performance bottlenecks. Respond with concise prioritized findings.",
      category: "AI Prompts",
      enabled: true,
    },
  ],
  history: [
    {
      id: "h-demo-1",
      ts: Date.now() - 1000 * 60 * 35,
      appId: "gmail",
      lang: "en",
      raw: "um hi team let's meet Tuesday—actually, make that Wednesday at 3 PM to review the swar type release",
      cleaned: "Hi team let's meet Wednesday at 3 PM to review the SwarType release.",
      fillersRemoved: 1,
      corrections: 1,
      dictionaryHits: 1,
      snippetsExpanded: [],
      isSample: true,
    },
    {
      id: "h-demo-2",
      ts: Date.now() - 1000 * 60 * 120,
      appId: "whatsapp",
      lang: "hi",
      raw: "arre yaar main um 6 baje tak pahunch jaunga",
      cleaned: "Main 6 baje tak pahunch jaunga",
      fillersRemoved: 3,
      corrections: 0,
      dictionaryHits: 0,
      snippetsExpanded: [],
      isSample: true,
    },
  ],
  notes: [
    {
      id: "n-demo-1",
      title: "Product Sync — Voice Dictation Launch (Sample)",
      createdAt: Date.now() - 1000 * 60 * 60 * 3,
      durationSec: 184,
      lang: "en",
      speakers: ["You", "Priya", "Arjun"],
      segments: [
        {
          id: "seg-1",
          speaker: "You",
          time: 0,
          timeLabel: "00:00",
          text: "Let's finalize the multilingual rollout with Hindi and English auto-detection.",
        },
        {
          id: "seg-2",
          speaker: "Priya",
          time: 42,
          timeLabel: "00:42",
          text: "We should polish the floating Flow Bubble and keep the warm ivory and obsidian contrast clean across desktop and mobile.",
        },
        {
          id: "seg-3",
          speaker: "Arjun",
          time: 95,
          timeLabel: "01:35",
          text: "I will verify fast on-device speech loading and test whisper mode gain boost by Friday.",
        },
        {
          id: "seg-4",
          speaker: "You",
          time: 140,
          timeLabel: "02:20",
          text: "Great, please share the QA checklist in Notion and follow up with everyone before release.",
        },
      ],
      summary: null,
      isSample: true,
    },
  ],
};

function sanitizeLegacyBrandText(str) {
  if (typeof str !== "string") return str;
  return str
    .replace(/wispr\s*flow/gi, "SwarType")
    .replace(/whisp?er\s*flow/gi, "SwarType")
    .replace(/flowscribe/gi, "SwarType")
    .replace(/tiny\s*asr/gi, "SwarType")
    .replace(/tiny\s*lid/gi, "auto-detect")
    .replace(/open[\s-]*ui/gi, "UI");
}

function migrateState(state) {
  state.dictionary = (state.dictionary || [])
    .filter((d) => !/tiny[\s_-]*(asr|lid)|silero|whisp?er[\s_-]*flow|wispr/i.test(`${d?.term || ""} ${d?.alias || ""}`))
    .map((d) => ({
      ...d,
      term: sanitizeLegacyBrandText(d.term),
      alias: sanitizeLegacyBrandText(d.alias),
    }));
  state.history = (state.history || []).map((h) => ({
    ...h,
    raw: sanitizeLegacyBrandText(h.raw),
    cleaned: sanitizeLegacyBrandText(h.cleaned),
  }));
  state.notes = (state.notes || []).map((n) => ({
    ...n,
    segments: (n.segments || []).map((seg) => ({
      ...seg,
      text: sanitizeLegacyBrandText(seg.text),
    })),
  }));
  return state;
}

export function loadState() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return structuredClone(DEFAULT_STATE);
    const parsed = JSON.parse(raw);
    return migrateState({
      ...structuredClone(DEFAULT_STATE),
      ...parsed,
      dictionary: Array.isArray(parsed.dictionary) ? parsed.dictionary : structuredClone(DEFAULT_STATE.dictionary),
      snippets: Array.isArray(parsed.snippets) ? parsed.snippets : structuredClone(DEFAULT_STATE.snippets),
      history: Array.isArray(parsed.history) ? parsed.history : structuredClone(DEFAULT_STATE.history),
      notes: Array.isArray(parsed.notes) ? parsed.notes : structuredClone(DEFAULT_STATE.notes),
    });
  } catch {
    return structuredClone(DEFAULT_STATE);
  }
}

export function saveState(state) {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch (err) {
    console.warn("Could not persist SwarType state:", err);
  }
}

export function uid(prefix = "id") {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}
