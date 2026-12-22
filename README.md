<div align="center">

<img src="./public/icon.svg" alt="Good News Translator icon" width="88" height="88" />

# Good News Translator

**Live sermon translation with built-in voice playback on every congregant's phone — right in the browser.**

**[Open the Live App →](https://good-news-translator.juyoung-m-yoo.workers.dev/)**

</div>

> [!NOTE]
> Speech recognition and translation run **locally on the booth computer**, and phones read translations aloud with their built-in device voice — no external AI service, API keys, app downloads, or accounts required.

## Features

- 🌐 **Languages:** Korean ↔ English, built to add more languages easily.
- 🎙️ **Simple booth presets:** Choose **Light**, **Moderate**, or **Heavy** in **Browser (WebGPU)** mode, or connect your own **Local Server**.
- 🗣️ **Device voice playback:** Uses each listener's built-in system voice with selectable voice and speed controls (`0.75×–1.5×`) plus one-tap replay on every line.
- 📖 **Made for church services:** Built-in glossary of all 66 Bible books and 110+ common church terms, Korean clause-completion buffering, recent-line context for smoother translation, plus your **Sermon topic / Scripture** and custom terms.
- 📱 **Easy sharing & transcripts:** Share a link or printable QR code from either the Broadcast or Listener screen, and copy or download the transcript anytime.

![Good News Translator — Broadcast console and Listener phone view](./docs/screenshot.png)

## Quick Start

### Listen In (Congregants)

1. Open **[Good News Translator](https://good-news-translator.juyoung-m-yoo.workers.dev/)**, or scan the QR code / open the room link shared by your church.
2. Tap a service (**Sunday Service** or **Main Sanctuary**), or expand **Or enter Room ID manually**, enter the room ID, and click **Join**.
3. Live captions appear automatically. Plug in headphones and tap **Start Listening** in the bottom dock to hear the live translation aloud — no downloads required.

> **Tip:** In the bottom dock, tap **Aa** for text size and **Bilingual** / **Translated only**, tap **1.0×** to choose a voice or adjust playback speed (`0.75×–1.5×`), and tap **⋯** to share a QR link or copy/download the transcript.

### Broadcast a Service (AV Booth / Operator)

1. Open **[Good News Translator](https://good-news-translator.juyoung-m-yoo.workers.dev/)** in Chrome or Edge on your AV booth computer (Apple Silicon Mac recommended) and switch to **Broadcast**.
2. Choose a room (**Sunday Service**, **Main Sanctuary**, or your own **Room ID**), enter a **Broadcast passcode**, and click **Start Broadcast**.
3. Click the **Share QR** icon to copy the room link or display/print the QR code for your congregation.
4. Use the **Audio**, **AI**, and **Glossary** icons on the left rail to configure your microphone, pick **Light** / **Moderate** / **Heavy** or **Local Server**, and optionally add today's **Sermon topic / Scripture**; then click **Start Mic**.

> **Tip:** In browser mode, AI models download automatically when you click **Start Broadcast** and stay saved on the booth computer for future services. For optional **Local Server** setup and model options, see [Architecture & Licensing](./docs/architecture.md).

## More Details

- **[Architecture & Licensing](./docs/architecture.md)** — How the app works, technical limits, and third-party licenses
- **[STT & Translation Benchmarks](./docs/benchmark.md)** — Accuracy, speed, and model comparisons for Korean ↔ English speech-to-text and translation
- **[Roadmap](./docs/roadmap.md)** — Planned upgrades in priority order, including browser speedups, optional fine-tuning, and Mac Studio options
