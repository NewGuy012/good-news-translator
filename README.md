<div align="center">

<img src="./public/icon.svg" alt="Good News Translation icon" width="108" height="108" />

# Good News Translation

**Live real-time English ↔ Korean sermon translation powered by on-device AI.**

[![Bun 1.5](https://img.shields.io/badge/Bun-1.5.0-fbf0df?logo=bun&logoColor=000000)](https://bun.com)
[![Cloudflare Workers](https://img.shields.io/badge/Cloudflare_Workers-Free_Tier-F38020?logo=cloudflare&logoColor=white)](https://workers.cloudflare.com)
[![Durable Objects](https://img.shields.io/badge/Durable_Objects-SQLite_+_Hibernation-F38020)](https://developers.cloudflare.com/durable-objects/)
[![React 19](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=000000)](https://react.dev)
[![Transformers.js](https://img.shields.io/badge/Transformers.js-v4_WebGPU%2FWASM-FFD21E?logo=huggingface&logoColor=000000)](https://huggingface.co/docs/transformers.js)
[![Languages](https://img.shields.io/badge/Languages-English_%E2%86%94_%ED%95%9C%EA%B5%AD%EC%96%B4-0B162C)](#how-it-works)
[![PWA Ready](https://img.shields.io/badge/PWA-Installable-5A0FC8?logo=pwa&logoColor=white)](#)

</div>

---

**Good News Translation** lets a church AV booth or speaker broadcast live English ↔ Korean sermon translation to congregants' phones—with **\$0 per-minute AI fees** and **no cloud AI API keys**. Speech recognition, translation, and text-to-speech run **locally in the browser**, while Cloudflare Workers' free tier relays compact transcript JSON to listeners in real time.

## How It Works

```text
AV Booth / Speaker (Browser)
  Mic (USB Mixer / Mic) or Text ──▶ Whisper (WebGPU/WASM) / Web Speech
                                ──▶ Chrome Built-in Translator / NLLB-200
                                ──▶ WebSocket publish (compact JSON)
                                              │
                             Cloudflare Workers + SQLite Durable Object
                                (WebSocket Hibernation, Free Tier)
                                              │
Congregation Phones (/r/sunday) ◀─────────────┘
  Live Bilingual Transcript (A-/A+, Bilingual / Translated-only, .txt / .md)
  + Screen Wake Lock + EN / 한국어 UI
  + Device SpeechSynthesis (instant) or opt-in Supertonic 2 Neural TTS (WebGPU)
```

### Key Features

- **Reusable Sunday Bulletin QR Codes:** Host rooms such as `/r/sunday` or `/r/main` stay ready between services with a calm bilingual waiting screen (_"Waiting for service to begin… / 예배 시작을 기다리는 중…"_), transitioning live as soon as the booth starts broadcasting.
- **100% On-Device AI (No Cloud API Keys):**
  - **Speech-to-Text:** On-device Whisper (`whisper-base` or `whisper-tiny` via WebGPU/WASM) or optional browser Web Speech API.
  - **Translation:** Chrome 138+ built-in `Translator` API with automatic fallback to on-device `NLLB-200` (`q8`).
  - **Audio Output (TTS):** Instant native OS/browser voices by default, plus an opt-in **Supertonic 2 ONNX** neural voice download (~260 MB) for capable devices.
- **Congregation-Friendly Mobile UX:** Auto-detected `EN / 한국어` UI toggle, Screen Wake Lock, `A- / A+` font sizing, Bilingual vs. Translated-only view, live backlog catch-up queue, and `.txt` / `.md` transcript export.
- **AV Booth Controls:** External/USB microphone selector, live level meter, `EN → KO` / `KO → EN` / `Auto` toggle with one-click flip, text input for Scripture or announcements, printable QR modal, and one-click model preloading.
- **Secure & Free-Tier Lean:** Static assets bypass Worker execution (`run_worker_first: ["/api/*", "/ws/*"]`). Host tokens are SHA-256 hashed and sent via `Sec-WebSocket-Protocol` (never in URLs). Rooms auto-expire after 2 hours of inactivity via Durable Object Alarms.

## Quick Start (Bun 1.5)

```bash
bun install --frozen-lockfile
bun run dev
```

Open `http://localhost:8787`, click **AV Booth / Host a Sermon**, enter a room ID (e.g., `sunday`) and passcode, and open `/r/sunday` in another tab or phone.

> **Tip for Sunday Morning:** Click **Preload Offline Models** in the Host console once while connected so Whisper (and NLLB-200 if needed) are cached in the browser before service begins.

## Verification & Tooling

All tooling runs natively on **Bun 1.5**:

```bash
bun run build                  # Bundle client, workers, and Cloudflare Worker
bun run verify                 # Check types, lint, format, and run tests
bun audit                      # Dependency vulnerability check
```

## Deploying to Cloudflare Workers Builds

This repository pins Bun v1.5 in `package.json`:

```json
"packageManager": "bun@1.5.0"
```

1. Connect the repo to **Cloudflare Workers Builds** (Bun `1.5.0` is selected automatically from `packageManager`).
2. Set the build command to `bun run build` and deploy command to `bunx wrangler deploy`.
3. _(Optional)_ Protect booth room creation globally with a secret:
   ```bash
   bunx wrangler secret put HOST_PASSCODE
   ```
   When `HOST_PASSCODE` is set, only operators supplying that passcode can claim rooms.

## Licensing, Copyright & Attributions

© 2026 **Good News Translation**. All rights reserved for original project code unless a repository `LICENSE` file is added. Third-party models and open-source packages are governed by their respective licenses below.

### On-Device AI Models

| Model                                                                                                                                       | Creator / ONNX Port          | License                                       |
| ------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- | --------------------------------------------- |
| [`whisper-base`](https://huggingface.co/onnx-community/whisper-base) / [`whisper-tiny`](https://huggingface.co/onnx-community/whisper-tiny) | OpenAI / `onnx-community`    | Apache-2.0 (original GitHub repo: MIT)        |
| [`nllb-200-distilled-600M`](https://huggingface.co/Xenova/nllb-200-distilled-600M)                                                          | Meta AI / `Xenova`           | **CC-BY-NC-4.0** (non-commercial use only)    |
| [`Supertonic-TTS-2-ONNX`](https://huggingface.co/onnx-community/Supertonic-TTS-2-ONNX)                                                      | Supertone / `onnx-community` | **OpenRAIL-M** (responsible-use restrictions) |

> **Note:** Built-in browser capabilities (device `speechSynthesis` voices, Web Speech API, and Chrome Built-in `Translator` API) are provided by the user's browser or operating system under their own terms. Because `nllb-200-distilled-600M` is licensed under **CC-BY-NC-4.0**, the NLLB-200 fallback translation model may only be used for non-commercial purposes (such as churches, research, and personal use).

### Open-Source Software & Tooling

| Package / Tool                                                             | Author / Maintainer | License           |
| -------------------------------------------------------------------------- | ------------------- | ----------------- |
| [`react`](https://react.dev) & `react-dom`                                 | Meta                | MIT               |
| [`@huggingface/transformers`](https://huggingface.co/docs/transformers.js) | Hugging Face        | Apache-2.0        |
| [`onnxruntime-web`](https://onnxruntime.ai)                                | Microsoft           | MIT               |
| [`uqr`](https://github.com/unjs/uqr)                                       | Anthony Fu          | MIT               |
| [`wrangler`](https://developers.cloudflare.com/workers/wrangler/)          | Cloudflare          | MIT OR Apache-2.0 |
| [`bun`](https://bun.com)                                                   | Oven / Bun          | MIT               |
