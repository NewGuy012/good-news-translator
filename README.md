<div align="center">

<img src="./public/icon.svg" alt="Good News Translator icon (Korean to English)" width="88" height="88" />

# Good News Translator

**Live Korean-to-English sermon translation with voice playback on every phone, right in the browser. All AI runs locally on the booth computer — no API keys, accounts, or fees.**

**[Open the Live App →](https://good-news-translator.juyoung-m-yoo.workers.dev/)**

</div>

## Features

- 🌐 **Korean → English first:** Live Korean ↔ English sermons, ready to expand to more languages.
- 🎙️ **Zero-setup booth AI:** Run locally in **Browser (WebGPU)**, or use an optional **Local Server**.
- 🗣️ **Consistent voice audio:** Broadcast **Supertonic 3** (10 EN/KO voices) to every phone, or fall back to built-in voices with `0.75×–1.5×` speed and replay.
- 📖 **Made for church:** 66 Bible books, 380+ terms, topic/notes, and `.txt` glossary import/export.
- 📱 **Easy sharing & transcripts:** Printable QR codes, room links, and one-click transcript copy or download.

![Good News Translator — Broadcast console and Listener phone view](./docs/screenshot.png)

## Quick Start

### Listen In (Congregants)

1. Open **[Good News Translator](https://good-news-translator.juyoung-m-yoo.workers.dev/)** or scan your church's QR code.
2. Pick **Sunday Service** or **Main Sanctuary** (or enter a **Room ID** manually and click **Join**).
3. Live captions appear right away with audio starting paused at `1.10×`. Plug in headphones and tap **Start Audio** when ready.

### Broadcast (AV Booth)

1. Open **[Good News Translator](https://good-news-translator.juyoung-m-yoo.workers.dev/)** in Chrome or Edge on the booth computer and switch to **Broadcast**.
2. Choose a room, enter a **Broadcast passcode**, and click **Start Broadcast**.
3. Click the **Share QR** icon button to copy the room link or print the QR code.
4. Set **Audio**, **AI**, and optional **Glossary** / sermon topic on the left rail, then click **Start Mic**.

> [!NOTE]
> **Browser (WebGPU) vs. Local Server:** **Browser** needs zero setup — just open the page and go. **Local Server** takes a one-time install on the booth computer for faster captions and higher-quality models.

### Local Server (Optional — Faster & Higher Quality)

Run translation directly on the booth computer for faster captions and higher accuracy:

1. **Install once:** [Bun](https://bun.sh) and [llama.cpp](https://github.com/ggml-org/llama.cpp) (`brew install llama.cpp`).
2. **Start it** from this project folder (first run downloads models once; it sleeps after 45 min quiet and exits automatically after 90 min idle):

   ```bash
   bun run local-ai
   ```

3. **Connect:** Open **Broadcast → AI** and choose **Local Server** — it connects automatically once ready. If your browser blocks the connection, allow **Apps on device** in site settings and reload.

#### macOS Menu Bar App (Optional — One-Click Launcher)

A lightweight native Swift menu bar app (`Good News Translator.app`, macOS 14+, no Bun or repo checkout required at runtime) manages local `llama-server` STT/LLM instances, wired-memory checks, and idle sleep/auto-exit, then opens `/host?ai=local` in your browser (using Browser Supertonic 3 TTS automatically when `:8082` isn't running).

1. **Install once:** `brew install llama.cpp` (or reuse an existing `Llama.app` binary).
2. **Build & package locally** (Command Line Tools only, no Xcode IDE required):

   ```bash
   bun run build:macos -- --dmg
   ```

   Outputs `dist/macos/Good News Translator.app` and `dist/macos/GoodNewsTranslator.dmg` (ad-hoc signed; right-click → **Open** once if copied to another Mac).

### Recommended Booth Hardware

| Setup                 | Models                           | Memory   | Hardware                     |
| --------------------- | -------------------------------- | -------- | ---------------------------- |
| **Browser (Default)** | `Cohere 2.0 Nano` + `Qwen3-4B`   | ~3.7 GB  | 16 GB+ WebGPU (Chrome/Edge)  |
| **Local — Light**     | `Cohere 2.0 Nano` + `Qwen3-4B`   | ~4.1 GB  | 8–16 GB (`light`)            |
| **Local — Balanced**  | `Cohere 2.0` + `Gemma 4 26B Q2`  | ~14.2 GB | 24 GB Mac (`balanced`, auto) |
| **Local — Best**      | `Cohere 2.0` + `Gemma 4 26B IQ4` | ~17.2 GB | 32 GB+ Mac (`best`)          |

## Docs

- **[Architecture & Licensing](./docs/architecture.md)** — How it works, limits, no-fine-tuning policy, and licenses
- **[Benchmarks](./docs/benchmark.md)** — STT and translation speed, accuracy, and model comparisons
- **[Roadmap](./docs/roadmap.md)** — Upcoming priorities, multi-language plans, and optional upgrades
