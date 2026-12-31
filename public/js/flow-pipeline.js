// SwarType Post-Processing Pipeline:
// - Auto-cleanup (filler words, stutters, spoken commands, mid-sentence self-corrections)
// - Custom Dictionary replacements & auto-learn diff suggestions
// - Voice Snippets expansion
// - Tone & Context Adaptation per target app (Gmail, WhatsApp, Notion, Docs, VS Code, ChatGPT)
// - Optional BYO LLM refinement (Gemini / OpenAI) with 100% offline local fallback
// - Meeting Notetaker extractive summarization & action-item extraction

export const TARGET_APPS = [
  {
    id: "gmail",
    name: "Gmail",
    tone: "Professional",
    badge: "Email",
    placeholder: "Compose your email by voice…",
    hint: "Polished punctuation, formal phrasing, greeting & sign-off friendly.",
  },
  {
    id: "whatsapp",
    name: "WhatsApp",
    tone: "Casual",
    badge: "Chat",
    placeholder: "Type or dictate a message…",
    hint: "Short, friendly, natural tone without stiff formatting.",
  },
  {
    id: "notion",
    name: "Notion",
    tone: "Structured",
    badge: "Docs",
    placeholder: "Start speaking notes, bullets, or tasks…",
    hint: "Turns spoken bullets and steps into clean structured Markdown lines.",
  },
  {
    id: "docs",
    name: "Google Docs",
    tone: "Clear & Editorial",
    badge: "Writing",
    placeholder: "Dictate paragraphs smoothly…",
    hint: "Well-paced prose with crisp sentence casing and paragraph breaks.",
  },
  {
    id: "vscode",
    name: "VS Code / Cursor",
    tone: "Technical",
    badge: "Code",
    placeholder: "// Speak a comment, commit message, or spec…",
    hint: "Preserves technical casing, trims fluff, concise engineering tone.",
  },
  {
    id: "chatgpt",
    name: "ChatGPT / Claude",
    tone: "Prompt",
    badge: "AI",
    placeholder: "Speak your prompt naturally…",
    hint: "Structures rambling thoughts into crisp, actionable AI prompts.",
  },
];

const FILLER_PHRASES = [
  /\b(?:you know|i mean|sort of|kind of|to be honest|at the end of the day|like i said)\s*,?\s*/gi,
  /\b(?:um+|uh+|er+|ah+|hmm+|emm+|umm+|uhh+)\s*,?\s*/gi,
  /\b(?:matlab|arre|toh matlab|yaar matlab|basically|actually(?=\s+(?:i|we|you|it|the|my)\b))\s*,?\s*/gi,
];

const SELF_CORRECTION_PATTERNS = [
  // "Tuesday—actually, make that Wednesday" / "Tuesday, wait, make that Wednesday"
  /\b([A-Z]?[\w:-]+(?:\s+[\w:-]+)?)\s*(?:—|--|,|\.)?\s*(?:actually|no\s+wait|wait\s+no|sorry|i\s+mean|make\s+that|correction|rather|scratch\s+that|nahi\s+nahi|nahi)\s*,?\s*(?:make\s+that|change\s+that\s+to|should\s+be|it(?:'s|\s+is))?\s+([A-Z]?[\w:-]+(?:\s+[\d:]+\s*(?:am|pm|AM|PM)?)?)/g,
];

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function applySpokenCommands(text) {
  let changes = 0;
  const rules = [
    [/\s*\bnew paragraph\b\s*/gi, "\n\n"],
    [/\s*\bnew line\b\s*/gi, "\n"],
    [/\s*\bbullet point\b\s*/gi, "\n• "],
    [/\s*\b(?:full stop|period)\b/gi, "."],
    [/\s*\bcomma\b/gi, ","],
    [/\s*\bquestion mark\b/gi, "?"],
    [/\s*\bexclamation (?:mark|point)\b/gi, "!"],
    [/\s*\bcolon\b/gi, ":"],
    [/\s*\bsemicolon\b/gi, ";"],
  ];
  let out = text;
  for (const [re, rep] of rules) {
    out = out.replace(re, () => {
      changes++;
      return rep;
    });
  }
  return { text: out, changes };
}

function removeFillers(text) {
  let removed = 0;
  let out = text;
  for (const re of FILLER_PHRASES) {
    out = out.replace(re, () => {
      removed++;
      return " ";
    });
  }
  // Remove standalone filler "like" surrounded by pauses/commas
  out = out.replace(/(?:,\s*|\s+)like(?:,\s+)/gi, () => {
    removed++;
    return ", ";
  });
  // Collapse immediate word stutters: "I I want to to go" -> "I want to go"
  out = out.replace(/\b(\p{L}+)(?:\s+\1\b)+/giu, (m, w) => {
    removed++;
    return w;
  });
  // Collapse immediate repeated 2-3 word phrases after clause splices ("pahunch jaunga pahunch jaunga")
  out = out.replace(/\b(\p{L}+(?:\s+\p{L}+){1,2})\s+\1\b/giu, (_, phrase) => {
    removed++;
    return phrase;
  });
  return { text: out, removed };
}

function applySelfCorrections(text) {
  let corrections = 0;
  let out = text;

  // Pattern 1: "Let's meet Tuesday—actually, make that Wednesday" -> "Let's meet Wednesday"
  // Keep explicit multi-clause replacements safe: only replace the 1-2 words right before correction cue.
  out = out.replace(
    /\b([\p{L}\d]+)\s*(?:—|--|,|\.\s*)?\s*(?:actually,?\s*make that|wait no,?\s*make that|no wait,?\s*make that|sorry,?\s*make that|scratch that,?\s*make that|change that to|nahi nahi)\s+([\p{L}\d]+(?:\s+(?:am|pm|PM|AM))?)/giu,
    (_, _old, replacement) => {
      corrections++;
      return replacement;
    }
  );

  // Pattern 2: "Send it to Rahul, sorry, Priya" -> "Send it to Priya"
  out = out.replace(
    /\b([\p{L}\d]+)\s*,\s*(?:sorry|wait no|no wait|actually)\s*,\s*([\p{L}\d]+)/giu,
    (_, _old, replacement) => {
      corrections++;
      return replacement;
    }
  );

  // Pattern 3: "for two, no wait, four" -> "for four"
  out = out.replace(
    /\b(one|two|three|four|five|six|seven|eight|nine|ten|\d+)\s*(?:,|—|--)?\s*(?:wait|no|wait no|no wait|actually)\s*,?\s*(one|two|three|four|five|six|seven|eight|nine|ten|\d+)/giu,
    (_, _old, replacement) => {
      corrections++;
      return replacement;
    }
  );

  // Pattern 4: trailing "scratch that" deletes previous clause
  out = out.replace(/[^.!?\n]+?\bscratch that\b[.!?]?/gi, () => {
    corrections++;
    return "";
  });

  // Pattern 5: Hinglish/English clause-spanning time correction ("5 baje tak office ... wait no 6 baje")
  out = out.replace(
    /(\b\d+(?::\d+)?\s*(?:baje|am|pm)?\b)([^.,!?]{0,42}?)\s*(?:,\s*)?(?:matlab\s+)?(?:wait\s+no|no\s+wait|actually|nahi\s+nahi)\s*,?\s*(\b\d+(?::\d+)?\s*(?:baje|am|pm)?\b)\s*(?:tak\b)?/giu,
    (_, _oldVal, middle, newVal) => {
      corrections++;
      return `${newVal}${middle}`;
    }
  );

  // Unused fallback regex reference avoided; keep constant exported if needed
  void SELF_CORRECTION_PATTERNS;

  return { text: out, corrections };
}

function applyDictionary(text, dictionary = []) {
  let applied = 0;
  let out = text;
  for (const entry of dictionary) {
    if (!entry.enabled || !entry.term) continue;
    const aliases = [entry.alias, ...(entry.aliases || [])]
      .filter(Boolean)
      .map((a) => a.trim())
      .filter(Boolean);
    // Also support case-insensitive normalization of the term itself
    const targets = aliases.length ? aliases : [entry.term];
    for (const alias of targets) {
      const re = new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRegExp(alias)}(?![\\p{L}\\p{N}_])`, "giu");
      out = out.replace(re, (match) => {
        if (match === entry.term) return match;
        applied++;
        return entry.term;
      });
    }
  }
  return { text: out, applied };
}

function applySnippets(text, snippets = []) {
  const expanded = [];
  let out = text;
  for (const snip of snippets) {
    if (!snip.enabled || !snip.trigger || !snip.expansion) continue;
    const re = new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRegExp(snip.trigger.trim())}(?![\\p{L}\\p{N}_])`, "giu");
    if (re.test(out)) {
      out = out.replace(re, () => snip.expansion);
      expanded.push(snip.trigger);
    }
  }
  return { text: out, expanded };
}

function normalizeSpacingAndPunctuation(text) {
  let out = text
    .replace(/[ \t]{2,}/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/\s+([,.;:!?])/g, "$1")
    // Insert space after punctuation except digits (times) and URL schemes (://)
    .replace(/([,;])([^\s\n\d])/g, "$1 $2")
    .replace(/:(?!\/\/)([^\s\n\d])/g, ": $1")
    .replace(/^[\s,.;:]+/, "")
    .trim();

  // Capitalize start of each sentence / paragraph / bullet item (Latin script)
  out = out.replace(/(^|[.!?]\s+|\n\n|\n[•-]\s*|^-\s*)([a-z])/g, (_, prefix, ch) => prefix + ch.toUpperCase());
  out = out.replace(/\bi\b/g, "I");
  out = out.replace(/\bi'([a-z]+)/gi, (_, tail) => `I'${tail.toLowerCase()}`);

  return out;
}

function adaptTone(text, appId, opts = {}) {
  if (!text) return text;
  let out = text.trim();
  const hasDevanagari = /[\u0900-\u097F]/.test(out);
  const endPunct = hasDevanagari ? "।" : ".";

  if (appId === "whatsapp") {
    // Casual: drop trailing period for short single sentences, keep ? and !
    if (out.length < 100 && !out.includes("\n") && /[.।]$/.test(out)) {
      out = out.slice(0, -1);
    }
    return out;
  }

  if (appId === "gmail") {
    // Professional: ensure closing punctuation and optional light casing polish
    out = out
      .replace(/\bwanna\b/gi, "want to")
      .replace(/\bgonna\b/gi, "going to")
      .replace(/\bgotta\b/gi, "have to")
      .replace(/\bkinda\b/gi, "somewhat")
      .replace(/\bthx\b|\bthanks a ton\b/gi, "thank you");
    if (out && !/[.!?।]$/.test(out)) out += endPunct;
    if (opts.autoGreeting && !/^(hi|hello|dear|good\s+(?:morning|afternoon|evening)|namaste)/i.test(out)) {
      out = `Hi,\n\n${out}`;
    }
    return out;
  }

  if (appId === "notion") {
    // Structured: detect "first ... second ... third ..." or inline bullet cues
    if (/^(?:first|1\.)\b/i.test(out) && /\b(?:second|2\.)\b/i.test(out)) {
      out = out
        .replace(/\b(?:first|firstly)\s*,?\s*/i, "- ")
        .replace(/\s*\b(?:second|secondly|then)\s*,?\s*/i, "\n- ")
        .replace(/\s*\b(?:third|thirdly|finally|lastly)\s*,?\s*/i, "\n- ");
      out = out.replace(/(^|\n)(-\s*)([a-z])/g, (_, nl, bullet, ch) => `${nl}${bullet}${ch.toUpperCase()}`);
    } else if (out && !/[.!?।:]$/.test(out) && !out.startsWith("• ") && !out.startsWith("- ")) {
      out += endPunct;
    }
    return out;
  }

  if (appId === "vscode") {
    // Technical: trim conversational openings
    out = out.replace(/^(?:hey|so|okay|alright|just wanted to say)\s*,?\s*/i, "");
    if (out && /^[a-z]/.test(out)) out = out[0].toUpperCase() + out.slice(1);
    return out;
  }

  if (appId === "chatgpt") {
    // Prompt: crisp imperative ending punctuation
    out = out.replace(/^(?:so basically|hey chatgpt|hey claude|ok so|so)\s*,?\s*/i, "");
    if (out && /^[a-z]/.test(out)) out = out[0].toUpperCase() + out.slice(1);
    if (out && !/[.!?।]$/.test(out)) {
      out += /^(what|why|how|when|where|who|can|could|would|should|is|are|do|does)\b/i.test(out) ? "?" : ".";
    }
    return out;
  }

  // Default / Google Docs
  if (out && !/[.!?।]$/.test(out)) out += endPunct;
  return out;
}

export function processTranscriptLocal(rawText, options = {}) {
  const {
    appId = "gmail",
    dictionary = [],
    snippets = [],
    autoCleanup = true,
    toneAdapt = true,
    autoGreeting = false,
  } = options;

  if (!rawText || !rawText.trim()) {
    return {
      raw: rawText || "",
      cleaned: "",
      stats: { fillersRemoved: 0, corrections: 0, commands: 0, dictionaryHits: 0, snippetsExpanded: [] },
    };
  }

  let text = rawText.trim();
  let fillersRemoved = 0;
  let corrections = 0;
  let commands = 0;
  let dictionaryHits = 0;
  let snippetsExpanded = [];

  if (autoCleanup) {
    const cmd = applySpokenCommands(text);
    text = cmd.text;
    commands = cmd.changes;

    const corr = applySelfCorrections(text);
    text = corr.text;
    corrections = corr.corrections;

    const fill = removeFillers(text);
    text = fill.text;
    fillersRemoved = fill.removed;
  }

  const dict = applyDictionary(text, dictionary);
  text = dict.text;
  dictionaryHits = dict.applied;

  const snip = applySnippets(text, snippets);
  text = snip.text;
  snippetsExpanded = snip.expanded;

  text = normalizeSpacingAndPunctuation(text);

  if (toneAdapt) {
    text = adaptTone(text, appId, { autoGreeting });
  }

  return {
    raw: rawText.trim(),
    cleaned: text,
    stats: { fillersRemoved, corrections, commands, dictionaryHits, snippetsExpanded },
  };
}

// Optional BYO LLM cleanup (only used when the user configures their own API key in Settings)
export async function refineWithLLM(rawText, { provider, apiKey, appId, language, dictionary = [] }) {
  if (!apiKey || !provider || provider === "none") return null;
  const appMeta = TARGET_APPS.find((a) => a.id === appId) || TARGET_APPS[0];
  const terms = dictionary.filter((d) => d.enabled).map((d) => d.term).join(", ");
  const systemPrompt = [
    `You are a precision speech-to-text cleanup assistant like Wispr Flow.`,
    `Target app: ${appMeta.name} (Tone: ${appMeta.tone}).`,
    `Language context: ${language || "auto (preserve the spoken language and code-switching)"}.`,
    terms ? `Custom dictionary spellings to preserve: ${terms}.` : "",
    `Remove filler words (um, uh, er, matlab, arre), resolve mid-sentence self-corrections, fix punctuation and grammar, adapt tone naturally, and return ONLY the cleaned text with no quotes or explanation.`,
  ]
    .filter(Boolean)
    .join(" ");

  if (provider === "gemini") {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${encodeURIComponent(apiKey)}`;
    const r = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: `${systemPrompt}\n\nRaw transcript:\n${rawText}` }] }],
      }),
    });
    if (!r.ok) throw new Error(`Gemini API ${r.status}`);
    const data = await r.json();
    const out = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
    return out || null;
  }

  if (provider === "openai") {
    const r = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: "gpt-4o-mini",
        temperature: 0.2,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: rawText },
        ],
      }),
    });
    if (!r.ok) throw new Error(`OpenAI API ${r.status}`);
    const data = await r.json();
    return data?.choices?.[0]?.message?.content?.trim() || null;
  }

  return null;
}

// Local extractive meeting summary + action items + key topics
export function summarizeMeetingLocal(segments = [], title = "Meeting Note") {
  const cleanSegs = segments.filter((s) => s.text && s.text.trim());
  if (!cleanSegs.length) {
    return {
      overview: "No transcript segments recorded yet.",
      highlights: [],
      actionItems: [],
      topics: [],
      speakerStats: [],
    };
  }

  const allText = cleanSegs.map((s) => s.text.trim()).join(" ");
  const sentences = allText
    .split(/(?<=[.!?।])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 18);

  const actionCue = /\b(will|need to|needs to|should|must|let's|action|todo|follow up|send|schedule|share|review|finalize|prepare|book|call|email|ship|fix|update|complete|deadline|by tomorrow|by friday|next week|karna hai|bhej|karein)\b/i;
  const actionItems = [];
  for (const s of cleanSegs) {
    if (actionCue.test(s.text)) {
      actionItems.push({
        speaker: s.speaker,
        text: s.text.trim(),
        time: s.timeLabel || "",
      });
    }
  }

  const speakerCounts = {};
  for (const s of cleanSegs) {
    const wc = s.text.trim().split(/\s+/).length;
    speakerCounts[s.speaker] = (speakerCounts[s.speaker] || 0) + wc;
  }
  const totalWords = Object.values(speakerCounts).reduce((a, b) => a + b, 0) || 1;
  const speakerStats = Object.entries(speakerCounts)
    .map(([speaker, words]) => ({ speaker, words, share: Math.round((words / totalWords) * 100) }))
    .sort((a, b) => b.words - a.words);

  const stop = new Set([
    "the","and","for","that","this","with","have","from","your","about","just","will","would","there","their","what","when","where","been","were","they","them","into","also","very","some","more","make","like","know","want","need","good","yeah","okay","sure","going","right","then","than","here","could","should","because","really","thing","things","time","work","team","mein","hai","aur","nahi","karna","kya","hoon","hum","aap","yeh","woh","bhi","par","tha","thi","the",
  ]);
  const freq = {};
  for (const word of allText.toLowerCase().match(/[\p{L}]{4,}/gu) || []) {
    if (stop.has(word)) continue;
    freq[word] = (freq[word] || 0) + 1;
  }
  const topics = Object.entries(freq)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([w]) => w);

  const highlights = sentences.slice(0, 4);
  const overview =
    sentences.length >= 2
      ? `${title} covered ${topics.slice(0, 3).join(", ") || "key updates"} across ${speakerStats.length} speaker${speakerStats.length > 1 ? "s" : ""} (${totalWords} words).`
      : `${allText.slice(0, 180)}${allText.length > 180 ? "…" : ""}`;

  return {
    overview,
    highlights,
    actionItems: actionItems.slice(0, 6),
    topics,
    speakerStats,
  };
}

// Suggest a dictionary correction when a user manually fixes a word in committed text
export function detectDictionarySuggestion(before, after) {
  if (!before || !after || before === after) return null;
  const a = before.trim().split(/\s+/);
  const b = after.trim().split(/\s+/);
  if (a.length !== b.length) return null;
  const diffs = [];
  for (let i = 0; i < a.length; i++) {
    const cleanA = a[i].replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
    const cleanB = b[i].replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
    if (cleanA && cleanB && cleanA !== cleanB) {
      diffs.push({ alias: cleanA, term: cleanB });
    }
  }
  return diffs.length === 1 ? diffs[0] : null;
}

// Sample raw utterances so users can test the full cleanup/tone/snippet pipeline with or without a mic
export const SAMPLE_UTTERANCES = [
  {
    label: "Self-correction (Email)",
    appId: "gmail",
    lang: "en",
    raw: "um hi team so uh let's meet Tuesday—actually, make that Wednesday at 3 PM to review the whisper flow integration and send the deck to Rahul, sorry, Priya before the call period",
  },
  {
    label: "Casual Hinglish (WhatsApp)",
    appId: "whatsapp",
    lang: "hi",
    raw: "arre yaar um main basically 5 baje tak office pahunch jaunga matlab wait no 6 baje tak pahunch jaunga coffee peete hain",
  },
  {
    label: "Snippet + Structured (Notion)",
    appId: "notion",
    lang: "en",
    raw: "first finalize tiny asr language packs second test whisper mode gain third share my calendar link with the design team",
  },
  {
    label: "Code Spec (VS Code)",
    appId: "vscode",
    lang: "en",
    raw: "hey uh we need to refactor the tiny asr worker bridge so it caches loaded models in memory and exposes audio level events comma no extra dependencies",
  },
  {
    label: "AI Prompt (ChatGPT)",
    appId: "chatgpt",
    lang: "en",
    raw: "so basically um explain how silero vad works inside tiny asr and uh give me a clean code review prompt",
  },
];
