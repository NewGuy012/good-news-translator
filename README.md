<div align="center">

<img src="./public/icon.svg" alt="Good News Translator icon (Korean to English)" width="88" height="88" />

# Good News Translator

**Live Korean-to-English sermon translation with voice playback on every phone — right in the browser.**

**[Open the Live App →](https://good-news-translator.juyoung-m-yoo.workers.dev/)**

</div>

> [!NOTE]
> Speech recognition, translation, and **Supertonic 3** Booth Voice run **locally on the booth computer** (in both **Browser (WebGPU)** and **Local Server** modes) — no API keys, app installs, or accounts needed.

## Features

- 🌐 **Korean → English first:** Live Korean ↔ English sermons, ready to expand to more languages.
- 🎙️ **Zero-setup booth AI:** Run locally in **Browser (WebGPU)**, or use an optional **Local Server**.
- 🗣️ **Consistent voice audio:** Broadcast **Supertonic 3** (English & Korean, `M1`–`M5` / `F1`–`F5`) from either **Browser (WebGPU)** (lazy-loaded with WebCodecs AAC) or **Local Server** (auto hybrid WebGPU/CPU) so every phone hears the same voice; otherwise phones use built-in voices, `0.75×–1.5×` speed, and one-tap replay.
- 📖 **Made for church:** 66 Bible books, 380+ terms, topic/notes, and `.txt` glossary import/export.
- 📱 **Easy sharing & transcripts:** Printable QR codes, room links, and one-click transcript copy or download.

![Good News Translator — Broadcast console and Listener phone view](./docs/screenshot.png)

## Quick Start

### Listen In (Congregants)

1. Open **[Good News Translator](https://good-news-translator.juyoung-m-yoo.workers.dev/)** or scan your church's QR code.
2. Pick **Sunday Service** or **Main Sanctuary** (or enter a **Room ID** manually and click **Join**).
3. Captions appear live with audio enabled by default. Plug in headphones (if your browser pauses autoplay, tap **Resume** or **Resume Audio**).

> **Controls:** **Aa** (text size & bilingual toggle) · **Voice** (voice picker & preview) · **1.10×** (playback speed) · **⋯** (QR code & transcript export).

### Broadcast (AV Booth)

1. Open **[Good News Translator](https://good-news-translator.juyoung-m-yoo.workers.dev/)** in Chrome or Edge on the booth computer and switch to **Broadcast**.
2. Choose a room, enter a **Broadcast passcode**, and click **Start Broadcast**.
3. Click the **Share QR** icon button to copy the room link or print the QR code.
4. Set **Audio**, **AI**, and optional **Glossary** / sermon topic on the left rail, then click **Start Mic**.

> In Browser mode, models download once on **Start Broadcast** and stay cached locally.

### Local Server (Optional — Faster & Higher Quality)

Run `llama.cpp` natively on the booth computer for ~1.4 s latency and `Gemma 4 26B-A4B` quality:

1. **Install once:** [Bun](https://bun.sh) and `llama.cpp` (`brew install llama.cpp`).
2. **Start the server** from this repo folder (first run downloads & caches models):

   ```bash
   bun run local-ai                           # Auto-picks Light / Balanced / Best for your RAM
   LOCAL_AI_PRESET=light bun run local-ai     # 8–16 GB (Qwen3-4B + Cohere 2.0 Nano)
   LOCAL_AI_PRESET=balanced bun run local-ai  # 24 GB Mac (Gemma 4 26B UD-Q2_K_XL + Cohere 2.0 GPU)
   LOCAL_AI_PRESET=best bun run local-ai      # 32 GB+ Mac (Gemma 4 26B UD-IQ4_XS + Cohere 2.0 GPU)
   LOCAL_TTS=0 bun run local-ai               # Skip Supertonic 3 Booth Voice server (:8082)
   TTS_DEVICE=cpu bun run local-ai            # Keep Supertonic 3 on CPU (default: auto hybrid WebGPU)
   OFFLINE=1 bun run local-ai                 # Offline from cache
   ```

3. **Connect:** In the Broadcast console's **AI** panel, switch to **Local Server** — status updates automatically once ready. If the HTTPS page blocks `localhost`, allow **Apps on device** in Site settings and reload.

### Recommended Booth Hardware

| Setup                          | Models                                                   | Size / RAM     | Recommended Hardware                                                        |
| ------------------------------ | -------------------------------------------------------- | -------------- | --------------------------------------------------------------------------- |
| **Browser (WebGPU) — Default** | `Cohere 2.0 Nano` + `Qwen3-4B` (+ lazy `Supertonic 3`)   | ~3.7 GB cache  | 16 GB+ Apple Silicon Mac or WebGPU GPU (Chrome/Edge)                        |
| **Local Server — Light**       | `Cohere Transcribe 2.0 Nano` + `Qwen3-4B`                | ~4.1 GB wired  | 8–16 GB laptop/desktop (`LOCAL_AI_PRESET=light bun run local-ai`)           |
| **Local Server — Balanced**    | `Cohere Transcribe 2.0` (GPU) + `Gemma 4 26B UD-Q2_K_XL` | ~14.2 GB wired | 24 GB Apple Silicon Mac (`bun run local-ai` auto-selects, ~2.2–2.8 GB free) |
| **Local Server — Best**        | `Cohere Transcribe 2.0` (GPU) + `Gemma 4 26B UD-IQ4_XS`  | ~17.2 GB wired | 32 GB+ Apple Silicon Mac (`LOCAL_AI_PRESET=best bun run local-ai`)          |

> Phones run no AI models. Benchmarks in [benchmark.md](./docs/benchmark.md) ran on an **Apple M5 Pro (24 GB)**; non-Mac RAM figures are estimates.

## Docs

- **[Architecture & Licensing](./docs/architecture.md)** — How it works, limits, no-fine-tuning policy, and licenses
- **[Benchmarks](./docs/benchmark.md)** — STT and translation speed, accuracy, and model comparisons
- **[Roadmap](./docs/roadmap.md)** — Upcoming priorities, multi-language plans, and optional upgrades
