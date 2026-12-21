<div align="center">

<img src="./public/icon.svg" alt="Good News Translator icon" width="88" height="88" />

# Good News Translator

**Live sermon translation and natural voice audio on every congregant's phone — right in the browser.**

**[Open the Live App →](https://good-news-translator.juyoung-m-yoo.workers.dev/)**

</div>

Good News Translator turns live spoken sermons into real-time captions and natural male/female neural voice audio for your congregation. Speech recognition, translation, and Supertonic 3 voice synthesis run locally on the AV booth computer (Apple Silicon WebGPU or optional local Metal/MLX servers) — congregation phones load instantly with zero downloads, zero accounts, and zero cloud AI API keys.

## Features

- 🌐 **Supported languages:** Korean ↔ English (built to add more languages easily)
- 🎙️ **High-accuracy AV booth AI:** Browser WebGPU presets (**Balanced**: Whisper Large-v3 Turbo fp16 + HY-MT1.5-1.8B; **High Accuracy**: Whisper Large-v3 + Qwen3-4B-Instruct) plus optional local `whisper-server` / `llama-server` / `/v1/audio/speech` servers
- 🗣️ **Natural voice on every phone:** Supertonic 3 neural TTS (default **M3** authoritative male, 10 voices `M1–M5` / `F1–F5`) synthesized once on the booth Mac and streamed as compact audio clips to phones (with pitch-preserved speed control and Device Voice fallback)
- 📖 **Sermon-aware context:** Built-in 66-book Bible glossary, ~60 pastoral/theological terms, 8-segment sliding context, optional **Sermon topic / Scripture** priming, and custom church glossary
- 📱 **Instant room sharing:** Share a direct link or printable QR code from the Host console, and copy or download transcripts (`.txt` / `.md`)

![Good News Translator — Host console and Listener phone view](./docs/screenshot.png)

## Quick Start

### Listen In (Congregants)

1. Open **[Good News Translator](https://good-news-translator.juyoung-m-yoo.workers.dev/)**, or scan the QR code / open the room link shared by your church.
2. Tap a service (**Sunday Service** or **Main Sanctuary**), or type a room code and click **Join**.
3. Live captions appear automatically. Plug in headphones and tap **Start Listening** in the bottom dock to hear the natural booth-streamed translation aloud — no downloads required on your phone.

> **Tip:** Use **A- / A+** in the bottom dock for quick text sizing, open **Voice & Display** to switch between **Bilingual** and **Translated only**, adjust playback speed (`0.75×–1.5×`), or fall back to **Device Voice**, and use the top-bar export button to copy or download the transcript.

### Host a Service (AV Booth / Operator)

1. Open **[Good News Translator](https://good-news-translator.juyoung-m-yoo.workers.dev/)** in Chrome/Edge on your Apple Silicon Mac (or desktop with WebGPU) and switch to **Host**.
2. Choose a room (**Sunday Service**, **Main Sanctuary**, or your own **Room ID**), enter a **Host passcode**, and click **Start Service**.
3. Click **Share QR** to display or print the QR code for your congregation.
4. Click **Configure** to open the **Audio & AI Setup** drawer (pick **Balanced** or **High Accuracy**, or switch to **Local Server**; pick a **Broadcast Voice** and click **Test Voice**; optionally set today's **Sermon topic / Scripture**), then click **Start Mic**.

> **Tip:** Before service starts, click **Preload Models** on the Audio & AI strip so Whisper, the translator, Silero VAD, and Supertonic 3 are cached locally ahead of time.

## More Details

- **[Architecture](./docs/architecture.md)** — Concurrent 3-stage booth pipeline, GNTA audio streaming, and Cloudflare Worker relay
- **[Development & Self-Hosting](./docs/development.md)** — Local dev, Apple Silicon Local Server recipes, and Cloudflare deployment
- **[Licensing & Attributions](./docs/licenses.md)** — Project terms and third-party model and software licenses
