<p align="center">
  <img src="public/assets/swartype-logo.jpg" alt="SwarType Logo" width="128" />
</p>

<h1 align="center">SwarType</h1>

<p align="center">
  A Wispr Flow–inspired multilingual Speech-to-Text web studio powered by the <strong>exact unmodified <a href="https://github.com/dkaraush/tinyasr">dkaraush/tinyasr</a></strong> WebAssembly engine (75+ languages &amp; auto-detection) and crafted with design patterns from <strong><a href="https://github.com/21ar/open-ui">21ar/open-ui</a></strong>.
</p>

---

## Features

- **On-Device Multilingual ASR (Exact TinyASR)**: Vendored **byte-for-byte unmodified** `tinyasr/` source code, C headers, and prebuilt WebAssembly binaries (`tinyasr.wasm`, `tinyasr-relaxed.wasm`, `tinyasr-mt.wasm`, `tinyasr-mt-relaxed.wasm`). Supports **37 model packs / 75+ languages & script variants** including Hindi, English, Hinglish, Marathi, Urdu, Gujarati, Bengali, Punjabi, Tamil, Telugu, Kannada, Malayalam, Spanish, Arabic, Chinese, Japanese, Korean, and more.
- **Universal Dictation Studio**: Target app context switcher for **Gmail**, **WhatsApp**, **Notion**, **Google Docs**, **VS Code / Cursor**, and **ChatGPT / Claude** with cursor-aware insertion, auto-copy to clipboard (`Ctrl/Cmd+V`), and a draggable **Floating Flow Bubble** with live voice waveform.
- **Auto-Cleanup & Formatting**: Removes English and Hindi/Hinglish filler words (`um`, `uh`, `matlab`, `arre`), resolves mid-sentence self-corrections (*"Let's meet Tuesday—actually, make that Wednesday"* → *"Let's meet Wednesday"*), collapses stutters, handles spoken punctuation commands (`new line`, `period`, `bullet point`), and shows a **Before / After diff card**.
- **Tone & Context Adaptation**: Automatically adapts output style — professional for Gmail, casual for WhatsApp, structured Markdown bullets for Notion, concise technical style for VS Code/Cursor, and crisp prompts for ChatGPT/Claude.
- **Custom Dictionary & Voice Snippets**: Learn unique names, acronyms, and spellings (including edit-diff suggestions), and expand short trigger phrases into full templates, URLs, or AI prompts.
- **Whisper Mode**: Optional pre-gain soft-limiter boost (`1.2×–4.0×`) applied outside TinyASR so quiet speech transcribes cleanly.
- **Flow Notetaker**: Bot-free meeting recording with speaker turn chips, timestamped transcripts, local extractive summaries & action items (plus optional BYO Gemini/OpenAI key stored only in browser `localStorage`), and `.md` export.
- **Languages Hub & File Transcription**: Searchable catalog of all 37 TinyASR model packs with live `tinylid` top-5 detection bars and drag-and-drop audio/video transcription with clickable word timestamps.

## Quick Start

```bash
npm start
```

Then open **http://localhost:4173**.

> **Cross-Origin Isolation (Multi-threaded WASM):** `server.mjs` sets `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` so `SharedArrayBuffer` and multi-threaded `tinyasr-mt-relaxed.wasm` run at full speed.

### Model Packs (~1.3 GB total)

To keep the repository lightweight, binary model weights (`tinyasr/models/*.gz`) are excluded from Git:

- **Automatic streaming (default):** `server.mjs` serves models from `./tinyasr/models/` if present, otherwise proxies them on demand from the official upstream mirror (`https://dkaraush.github.io/tinyasr/models/`).
- **Offline download (recommended for local use):**
  ```bash
  # Core starter packs (~70 MB): VAD, tinypar, tinylid, English/Russian/Ukrainian, Hindi/Marathi/Urdu
  npm run download-models

  # Or download all 37 model packs (~1.3 GB)
  node scripts/download-models.mjs --all
  ```

## Project Structure

```text
SwarType/
├── public/
│   ├── assets/swartype-logo.jpg   # SwarType brand logo
│   ├── css/styles.css             # Open UI–inspired design system (light & dark)
│   ├── js/
│   │   ├── app.js                 # UI controller, shortcuts, bubble, modals
│   │   ├── flow-pipeline.js       # Auto-cleanup, tone adaptation, snippets, summaries
│   │   ├── store.js               # localStorage persistence
│   │   └── tinyasr-client.js      # Bridge to exact unmodified TinyASR workers
│   ├── vendor/tinyasr/runtime.json# Verbatim extracted worker scripts & registries
│   └── index.html
├── scripts/
│   └── download-models.mjs        # Optional offline model downloader
├── tinyasr/                       # Exact unmodified dkaraush/tinyasr (src, include, web, WASM)
├── extract-tinyasr.mjs            # Extracts verbatim worker scripts from tinyasr/web/index.html
├── server.mjs                     # Zero-dependency COOP/COEP HTTP server + model mirror fallback
└── package.json
```

## Exact TinyASR Integrity

Every file inside `tinyasr/` (`src/`, `include/`, `web/`, `Cargo.toml`, `LICENSE`, `README.md`) is preserved **unmodified** from [`dkaraush/tinyasr`](https://github.com/dkaraush/tinyasr) (Apache License 2.0). Running `node extract-tinyasr.mjs` verifies and prints the SHA-256 fingerprint of `tinyasr/web/index.html`, which is also visible inside **Settings → Diagnostics** in the app.

## Design References (`21ar/open-ui`)

UI interactions and visual language draw from [`21ar/open-ui`](https://github.com/21ar/open-ui):
- **Wispr Flow** (`2283354566` / `1021040335`): Floating obsidian pill bubble, warm ivory surfaces, onboarding slide carousel.
- **Granola** (`2070659804` / `1414948642`): Editorial serif headings, sage accents, clean meeting notepad layout.
- **Claude** (`2816441052` / `1337818283`): Rounded pebble setting rows and audio-reactive terracotta border glow.

## Credits & Licenses

- **Speech Engine**: [`dkaraush/tinyasr`](https://github.com/dkaraush/tinyasr) — Apache License 2.0 (see `tinyasr/LICENSE`).
- **Voice Activity Detection**: Silero VAD (MIT).
- **UI Reference Library**: [`21ar/open-ui`](https://github.com/21ar/open-ui).
