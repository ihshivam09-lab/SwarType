# SwarType

Simple, everyday, **100% offline** voice-to-text notepad for English, Hindi, Hinglish, and 75+ languages.

## Features

- **100% Offline Voice-to-Text**: Runs right on your device with no API keys or internet required after a one-tap language download.
- **Auto, Hindi, English & Hinglish**: Quick top-bar language switcher with 75+ languages available via the `+` picker.
- **Two Simple Modes**: **Raw** (exact words spoken) and **Clean** (gently removes filler words like `"umm"`, `"uh"`, `"matlab"` and adds natural punctuation).
- **Warm Everyday Notepad**: `#FAF9F6` off-white canvas, `#FFFFFF` card, comfortable `19px` typography, one-tap Dark Mode, live gray words turning crisp dark once settled, and a friendly blue **Tap / Hold to speak** pill.
- **Saved Notes & Pro Ready**: Slide-over Saved Notes drawer (search, open, copy, edit, delete, swipe-to-delete) and a clean Pro modal (`15 min / day` free vs. unlimited offline use + custom word spellings) ready for **Razorpay** or **Google Play Billing**.
- **Web & Android APK Ready**: Preconfigured PWA (`manifest.json`, `sw.js`) and Capacitor config (`capacitor.config.json` → `dist/`).

## Quick Start

```bash
npm start
```

Open `http://localhost:4173`.

## Build & Android APK (Capacitor)

```bash
npm run build
npx @capacitor/cli add android
npx @capacitor/cli sync android
npx @capacitor/cli open android
```
