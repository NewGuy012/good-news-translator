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

Run translation directly on the booth computer for faster captions and higher accuracy (on macOS, you can also use the [macOS Menu Bar App](#macos-menu-bar-app-one-click-local-ai) below instead of Terminal):

1. **Install once:** [Bun](https://bun.sh) and [llama.cpp](https://github.com/ggml-org/llama.cpp) (`brew install llama.cpp`).
2. **Start it** from this project folder (first run downloads models once; it sleeps after 45 min quiet and exits automatically after 90 min idle):

   ```bash
   bun run local-ai
   ```

3. **Connect:** Open **Broadcast → AI** and choose **Local Server** — it connects automatically once ready. If your browser blocks the connection, allow **Apps on device** in site settings and reload.

### macOS Menu Bar App (One-Click Local AI)

Start Local AI from the Mac menu bar in one click — no Terminal needed. It picks the right preset for your Mac's memory, opens the broadcast console automatically, and sleeps or quits when idle.

![Good News Translator macOS Menu Bar App](./docs/macos-menubar.png)

1. **Install once:** `brew install llama.cpp` (or reuse an existing `Llama.app` install).
2. **Download the app** (macOS 14+, Apple Silicon): **[GoodNewsTranslator.dmg](https://github.com/NewGuy012/good-news-translator/releases/latest/download/GoodNewsTranslator.dmg)** (all versions on [GitHub Releases](https://github.com/NewGuy012/good-news-translator/releases)), open it, and drag **Good News Translator** to **Applications**.
3. **First launch:** Open **Good News Translator** and click **Start Broadcast**. Because this build is not Apple-notarized, macOS 15+ may block the first launch — open **System Settings → Privacy & Security** and click **Open Anyway** once.

> Building from source? Run `bun run build:macos -- --dmg` (outputs `dist/macos/GoodNewsTranslator.dmg`). Push a `v*` tag or run the **Release macOS Menu Bar** GitHub Action to publish a new `.dmg`.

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
