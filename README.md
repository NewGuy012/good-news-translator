<div align="center">

<img src="./public/icon.svg" alt="Good News Translator icon" width="88" height="88" />

# Good News Translator

**Live sermon translation and natural voice audio on every congregant's phone — right in the browser.**

**[Open the Live App →](https://good-news-translator.juyoung-m-yoo.workers.dev/)**

</div>

Good News Translator turns live spoken sermons into real-time captions and natural voice audio for your congregation. Everything runs directly on your AV booth computer with no external AI service to set up — and congregants join from a link with no app downloads or accounts.

## Features

- 🌐 **Languages:** Korean ↔ English, built to add more languages easily.
- 🎙️ **Simple booth presets:** Choose **Light**, **Moderate**, **Heavy**, or **Intensive** right in your browser, or connect your own **Local Server**.
- 🗣️ **Natural voices:** 10 lifelike male and female voices generated once on the booth computer and streamed to phones, with speed control and a built-in **Device Voice** backup.
- 📖 **Made for church services:** Built-in glossary of all 66 Bible books and common church terms, keeps recent context for smoother translation, and supports your **Sermon topic / Scripture** and custom terms.
- 📱 **Easy sharing & transcripts:** Share a link or printable QR code from the Host screen, and copy or download the transcript anytime.

![Good News Translator — Host console and Listener phone view](./docs/screenshot.png)

## Quick Start

### Listen In (Congregants)

1. Open **[Good News Translator](https://good-news-translator.juyoung-m-yoo.workers.dev/)**, or scan the QR code / open the room link shared by your church.
2. Tap a service (**Sunday Service** or **Main Sanctuary**), or type a room code and click **Join**.
3. Live captions appear automatically. Plug in headphones and tap **Start Listening** in the bottom dock to hear the live translation aloud — no downloads required.

> **Tip:** Use **A- / A+** in the bottom dock for text size, open **Voice & Display** to switch between **Bilingual** and **Translated only**, adjust playback speed (`0.75×–1.5×`), or switch to **Device Voice**. Use the top-bar export button to copy or download the transcript.

### Host a Service (AV Booth / Operator)

1. Open **[Good News Translator](https://good-news-translator.juyoung-m-yoo.workers.dev/)** in Chrome or Edge on your AV booth computer (Apple Silicon Mac recommended) and switch to **Host**.
2. Choose a room (**Sunday Service**, **Main Sanctuary**, or your own **Room ID**), enter a **Host passcode**, and click **Start Service**.
3. Click **Share QR** to display or print the QR code for your congregation.
4. Click the **Settings** icon in the top-right header to open the **Audio**, **AI**, and **Glossary** tabs (choose a microphone and **Broadcast Voice**, pick **Light** / **Moderate** / **Heavy** / **Intensive** or **Local Server**, and optionally add today's **Sermon topic / Scripture**), then click **Start Mic**.

> **Tip:** In **Browser** mode, the AI models download and initialize automatically on the booth computer when you click **Start Service** (and stay cached for future services).

## More Details

- **[Architecture & Licensing](./docs/architecture.md)** — Technical overview, how live streaming works, and third-party licenses
