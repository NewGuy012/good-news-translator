<div align="center">

<img src="./public/icon.svg" alt="Good News Translator icon" width="88" height="88" />

# Good News Translator

**Live sermon translation on every congregant's phone — right in the browser.**

**[Open the Live App →](https://good-news-translator.juyoung-m-yoo.workers.dev/)**

</div>

Good News Translator turns live spoken sermons into real-time captions and spoken audio for your congregation. There are no apps to install, no accounts to create, and no per-minute fees — everything runs directly in the browser.

## Features

- 🌐 **Supported languages:** Korean ↔ English (built to add more languages easily)
- 🎧 **Live captions & spoken audio:** Read bilingual or translated-only captions, or listen with headphones using adjustable voices and playback speed
- 📱 **Simple room sharing:** Share a direct link or printable QR code from the Host console
- 📝 **Transcripts & manual messages:** Type verses or announcements to translate on the fly, and copy or download transcripts (`.txt` / `.md`)
- ✨ **Works in any modern browser:** No app downloads, accounts, or per-minute fees, with light and dark themes

![Good News Translator — Host console and Listener phone view](./docs/screenshot.png)

## Quick Start

### Listen In (Congregants)

1. Open **[Good News Translator](https://good-news-translator.juyoung-m-yoo.workers.dev/)**, or scan the QR code / open the room link shared by your church.
2. Tap your service (**Sunday Service** or **Main Sanctuary**), or tap **Enter room code**, type the code, and select **Listen Live**.
3. Live captions appear automatically. Plug in headphones and tap **Start Listening** to hear the translation spoken aloud.

> **Tip:** Open **Voice & Display** to adjust text size, switch between **Bilingual** and **Translated only**, or change the voice and playback speed. You can also copy or download the transcript anytime.

### Host a Service (AV Booth / Operator)

1. Open **[Good News Translator](https://good-news-translator.juyoung-m-yoo.workers.dev/)** and click **Host** in the top bar.
2. Choose a room (**Sunday Service**, **Main Sanctuary**, or your own **Room ID**), enter a **Host passcode** (create one for this session, or use your booth passcode), and click **Start Service**.
3. Click **Share QR / Link** to display or print the QR code (or copy the link) for your congregation.
4. Pick the translation direction and click **Start Mic** to start translating live speech. You can also type verses or announcements under **Manual Text Broadcast**, and click **End Service** when finished.

> **Tip:** Before service starts, click **Preload Offline Models** under **Audio & AI Setup** so the translation tools are ready ahead of time.

## More Details

- **[Architecture](./docs/architecture.md)** — How on-device speech recognition, translation, and live room relay work
- **[Development & Self-Hosting](./docs/development.md)** — Running locally and deploying your own instance
- **[Licensing & Attributions](./docs/licenses.md)** — Project terms and third-party model and software licenses
