// Simple local text cleanup for SwarType — 2 easy modes:
//   - "raw":   Exact words spoken, untouched.
//   - "clean": Gently removes fillers ("umm", "uh", "matlab", "arre") and adds natural punctuation
//              without changing your natural tone.

export const TEXT_MODES = [
  { id: "raw", label: "Raw" },
  { id: "clean", label: "Clean" },
];

const FILLER_PATTERNS = [
  /(?<!\b(?:let|lets|let's|do|did|don't|if|as|make|when|what|that|how)\s)\b(?:you know|i mean|sort of|kind of|to be honest|at the end of the day|like i said)\s*,?\s*/gi,
  /\b(?:um+|uh+|er+|ah+|hmm+|emm+|umm+|uhh+)\s*,?\s*/gi,
  /\b(?:matlab|arre|yaar|toh matlab|yaar matlab|basically)\s*,?\s*/gi,
];

function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function applySpokenPunctuation(text) {
  return text
    .replace(/\s*\bnew paragraph\b\s*/gi, "\n\n")
    .replace(/\s*\bnew line\b\s*/gi, "\n")
    .replace(/\s*\b(?:full stop|period)\b/gi, ".")
    .replace(/\s*\bcomma\b/gi, ",")
    .replace(/\s*\bquestion mark\b/gi, "?")
    .replace(/\s*\bexclamation (?:mark|point)\b/gi, "!");
}

function removeFillers(text) {
  let removed = 0;
  let out = text;

  for (const re of FILLER_PATTERNS) {
    out = out.replace(re, () => {
      removed++;
      return " ";
    });
  }

  // Standalone filler "like" between pauses
  out = out.replace(/(?:,\s*|\s+)like(?:,\s+)/gi, () => {
    removed++;
    return ", ";
  });

  // Gentle stutter collapse: "I I want" -> "I want"
  out = out.replace(/\b(\p{L}+)(?:\s+\1\b)+/giu, (_, word) => {
    removed++;
    return word;
  });

  return { text: out, removed };
}

function applyMyWords(text, words = []) {
  let out = text;
  for (const entry of words) {
    if (!entry?.enabled || !entry.term) continue;
    const targets = [entry.alias, entry.term].filter(Boolean).map((s) => s.trim()).filter(Boolean);
    for (const alias of targets) {
      const re = new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRegExp(alias)}(?![\\p{L}\\p{N}_])`, "giu");
      out = out.replace(re, entry.term);
    }
  }
  return out;
}

function tidyPunctuation(text) {
  let out = text
    .replace(/[ \t]{2,}/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/\s+([,.;:!?।])/g, "$1")
    .replace(/([,;])([^\s\n\d])/g, "$1 $2")
    .replace(/^[\s,.;:]+/, "")
    .trim();

  // Capitalize start of each sentence / new line (Latin script)
  out = out.replace(/(^|[.!?]\s+|\n)([a-z])/g, (_, prefix, ch) => prefix + ch.toUpperCase());
  out = out.replace(/\bi\b/g, "I");
  out = out.replace(/\bi'([a-z]+)/gi, (_, tail) => `I'${tail.toLowerCase()}`);

  if (out && !/[.!?।:]$/.test(out)) {
    const hasDevanagari = /[\u0900-\u097F]/.test(out);
    out += hasDevanagari ? "।" : ".";
  }
  return out;
}

export function formatText(rawText, { mode = "clean", dictionary = [] } = {}) {
  const original = String(rawText || "").trim();
  if (!original) return { raw: "", text: "", fillersRemoved: 0 };

  if (mode === "raw") {
    return { raw: original, text: original, fillersRemoved: 0 };
  }

  let text = applySpokenPunctuation(original);
  const { text: withoutFillers, removed } = removeFillers(text);
  text = applyMyWords(withoutFillers, dictionary);
  text = tidyPunctuation(text);

  return { raw: original, text, fillersRemoved: removed };
}

// Friendly everyday samples so anyone can test Raw vs Clean with one tap
export const SAMPLE_NOTES = [
  {
    id: "en",
    label: "English",
    lang: "en",
    raw: "um hey just wanted to remind you that we're meeting tomorrow at 11 AM uh please bring the updated notes",
  },
  {
    id: "hinglish",
    label: "Hinglish",
    lang: "hinglish",
    raw: "arre yaar um main 6 baje tak ghar pahunch jaunga matlab chai saath mein peete hain",
  },
  {
    id: "list",
    label: "Quick note",
    lang: "en",
    raw: "um buy milk bread and apples comma call mom in the evening new line finish the slides before 5 PM",
  },
];
