<div align="center">

<img src="./public/icon.svg" alt="Good News Translator icon (Korean to English)" width="88" height="88" />

# Good News Translator

**Live Korean-to-English sermon translation with voice playback on every phone — right in the browser.**

**[Open the Live App →](https://good-news-translator.juyoung-m-yoo.workers.dev/)**

</div>

> [!NOTE]
> Speech recognition and translation run **locally on the booth computer**. Phones read translations aloud using their built-in voice — no API keys, app installs, or accounts needed.

## Features

- 🌐 **Korean → English first:** Live Korean-to-English sermons (plus English → Korean), ready for more languages later.
- 🎙️ **Local, zero-setup booth AI:** Run directly in **Browser (WebGPU)** mode, or switch to an optional **Local Server**.
- 🗣️ **Built-in phone audio:** System voice playback with selectable voices, speed (`0.75×–1.5×`), and one-tap replay.
- 📖 **Made for church services:** 66 Bible books, 380+ church terms, sermon topic/notes, and a custom glossary (`.txt` import/export).
- 📱 **Easy sharing & transcripts:** Printable QR codes, shareable links, and one-click transcript copy or download.

![Good News Translator — Broadcast console and Listener phone view](./docs/screenshot.png)

## Quick Start

### Listen In (Congregants)

1. Open **[Good News Translator](https://good-news-translator.juyoung-m-yoo.workers.dev/)** or scan your church's QR code.
2. Pick **Sunday Service** or **Main Sanctuary** (or enter a **Room ID** manually and click **Join**).
3. Captions appear live. Plug in headphones and tap **Start Listening** to hear them aloud.

> **Controls:** **Aa** (text size & bilingual toggle) · **1.0×** (voice & speed) · **⋯** (QR code & transcript export).

### Broadcast (AV Booth)

1. Open **[Good News Translator](https://good-news-translator.juyoung-m-yoo.workers.dev/)** in Chrome or Edge on the booth computer and switch to **Broadcast**.
2. Choose a room, enter a **Broadcast passcode**, and click **Start Broadcast**.
3. Click **Share QR** to copy the room link or print the QR code.
4. Set **Audio**, **AI**, and optional **Glossary** / sermon topic on the left rail, then click **Start Mic**.

> In Browser mode, models download once on **Start Broadcast** and stay cached locally. See [Architecture](./docs/architecture.md) for optional **Local Server** setup.

### Recommended Booth Hardware

| Setup                          | Models                                      | Size / RAM     | Recommended Hardware                                                                                  |
| ------------------------------ | ------------------------------------------- | -------------- | ----------------------------------------------------------------------------------------------------- |
| **Browser (WebGPU) — Default** | `Whisper Turbo` + `Qwen3-4B`                | ~4.19 GB cache | 16 GB+ Apple Silicon Mac or WebGPU GPU (Chrome/Edge)                                                  |
| **Local Server — Fast**        | `Cohere Transcribe 2.0 Nano` + `Qwen3-4B`   | ~4.0 GB RAM    | 8–16 GB laptop/desktop (`STT_PRESET=cohere-transcribe-2.0-nano LLM_PRESET=qwen3-4b bun run local-ai`) |
| **Local Server — Default**     | `Cohere Transcribe 2.0` + `Gemma 4 26B-A4B` | ~17.3 GB RAM   | 24 GB+ Apple Silicon Mac (`bun run local-ai`)                                                         |

> Phones run no AI models. Benchmarks in [benchmark.md](./docs/benchmark.md) ran on an **Apple M5 Pro (24 GB)**; non-Mac RAM figures are estimates.

## Docs

- **[Architecture & Licensing](./docs/architecture.md)** — How it works, limits, no-fine-tuning policy, and licenses
- **[Benchmarks](./docs/benchmark.md)** — STT and translation speed, accuracy, and model comparisons
- **[Roadmap](./docs/roadmap.md)** — Upcoming priorities, multi-language plans, and optional upgrades
