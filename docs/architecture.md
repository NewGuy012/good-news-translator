# Architecture Overview

**Good News Translator** runs speech recognition, translation, and text-to-speech **directly in the browser**. Cloudflare Workers and SQLite Durable Objects only serve static assets and relay compact JSON messages between the booth and listeners.

> For local development and deployment, see [development.md](./development.md). For user instructions, see [README.md](../README.md).

## 1. System Overview

```mermaid
flowchart LR
  subgraph Host["AV Booth / Speaker Browser"]
    Input["Mic (USB / Built-in) or Text"]
    AI["On-Device AI Worker (Whisper, NLLB-200)"]
    Input --> AI
  end

  subgraph Edge["Cloudflare Edge (Free Tier)"]
    Assets["Static Assets (PWA + Bundles)"]
    Worker["Worker Router (/api/*, /ws/*)"]
    DO["TranslationRoom (SQLite Durable Object)"]
    Worker --> DO
  end

  subgraph Listeners["Congregation Phones (/r/room)"]
    UI["Bilingual Transcript + Export (.txt / .md)"]
    TTS["SpeechSynthesis or Supertonic 2 TTS"]
  end

  HF["Hugging Face CDN (first load, cached)"] -.-> AI
  HF -.-> TTS
  Host -- "POST /api/rooms + WSS publish" --> Worker
  DO -- "WSS broadcast (Hibernation)" --> Listeners
  Assets -. "Direct static delivery" .-> Host
  Assets -. "Direct static delivery" .-> Listeners
```

Static requests bypass the Worker (`run_worker_first: ["/api/*", "/ws/*"]`). Only API calls and WebSocket traffic wake the Worker and Durable Object.

## 2. Live Room & Messaging Flow

Each room ID (for example `sunday`) maps to one `TranslationRoom` SQLite Durable Object.

```mermaid
sequenceDiagram
  participant H as Host (AV Booth)
  participant W as Worker Router
  participant R as TranslationRoom DO
  participant L as Listener (/r/sunday)

  H->>W: POST /api/rooms (roomId, passcode)
  W->>R: Claim room (SHA-256 tokenHash, live=false)
  R-->>H: 200 OK (roomId, tokenHash)

  H->>R: WSS /ws/sunday?role=host (Sec-WebSocket-Protocol: auth.hash)
  L->>R: WSS /ws/sunday (read-only listener)
  R-->>L: snapshot (live, listenerCount, last 200 segments)

  H->>R: start (explicit Start Service button)
  R-->>L: status (live=true)

  H->>R: interim (live preview, not persisted)
  R-->>L: interim

  H->>R: publish (final segment with ID)
  R->>R: Deduplicate & store in SQLite (max 200 rows)
  R-->>L: segment

  H->>R: end or clear
  R-->>L: status (live=false) or cleared
  Note over R: 2-hour inactivity alarm deletes room state when no sockets remain
```

- **Auth without URL secrets:** Host tokens are SHA-256 hashed (`gnt-v1:<roomId>:<passcode>`) and sent in `Sec-WebSocket-Protocol`, never query parameters.
- **Keepalive & reconnect:** Clients ping every 25 s and reconnect with exponential backoff (up to 10 s).
- **Idempotent publishing:** Segments are deduplicated by client `id` and assigned monotonic `seq` numbers.

## 3. On-Device AI Pipeline

All AI models download from Hugging Face once and stay cached in browser storage (`env.useBrowserCache = true`).

```mermaid
flowchart TD
  subgraph Capture["1. Speech Input (Host)"]
    Mic["Microphone -> AudioWorklet (16 kHz, 100 ms PCM)"]
    VAD["RMS Voice Activity Detection (300 ms pre-roll, 700 ms silence, 7 s max)"]
    Whisper["Whisper (base / tiny, explicit source lang) via WebGPU (fp32/q4) or WASM (q8)"]
    WebSpeech["Optional Web Speech API (source BCP-47 from registry)"]
    Typed["Manual Text Input"]
    Mic --> VAD --> Whisper
  end

  subgraph Translate["2. Translation (Host)"]
    Direction["Direction (currently KO->EN default, toggleable to EN->KO)"]
    Chrome["Chrome Built-in Translator (preloads default pair, lazy others)"]
    NLLB["Fallback: NLLB-200 distilled 600M (WASM q8)"]
    Direction --> Chrome
    Chrome -. "If unavailable or fails" .-> NLLB
  end

  subgraph Playback["3. Audio Output (Listener, Optional)"]
    Queue["Playback Queue (max 2 queued, drops oldest when behind)"]
    Native["Device SpeechSynthesis (instant)"]
    Neural["Opt-in: Supertonic 2 ONNX (F1 / M1, WebGPU or WASM)"]
    Queue --> Native
    Queue --> Neural
  end

  Whisper --> Direction
  WebSpeech --> Direction
  Typed --> Direction
  Chrome --> Relay["WebSocket JSON Relay"]
  NLLB --> Relay
  Relay --> Queue
```

## 4. Routes & Key Constraints

| Surface        | Route / Endpoint         | Purpose                                                                           |
| -------------- | ------------------------ | --------------------------------------------------------------------------------- |
| Landing & Join | `/`                      | Preset service buttons with collapsible manual room-code entry                    |
| Listener view  | `/r/:roomId`             | Live transcript, wake lock, export, optional TTS                                  |
| Host console   | `/host`, `/host/:roomId` | Room/passcode, Start/End Service, mic selector, AI controls, text input, QR modal |
| Health check   | `GET /api/health`        | Returns `{ ok: true }`                                                            |
| Claim room     | `POST /api/rooms`        | Validates room/passcode and returns `tokenHash`                                   |
| Live relay     | `WS /ws/:roomId`         | Hibernating WebSocket (`?role=host` for booth)                                    |

- **Room IDs:** 2–32 lowercase letters, numbers, or hyphens.
- **Bounds:** `16 KB` max WebSocket frame, `2,000` chars max per text field, `4 KB` max claim body, `128` chars max passcode.
- **Global protection:** Setting the optional `HOST_PASSCODE` Worker secret restricts room creation to booth operators (compared in constant time).
- **Retention:** Up to `200` recent segments per room; rooms auto-expire after `2 hours` of inactivity (active host sockets prevent mid-service resets; reclaiming an expired room closes stale host sockets with code `4001`).
- **Header controls:** **Join** / **Host** route navigation, persistent light/dark theme toggle (defaults to OS preference, pre-paint `data-theme` script prevents flash), an Info & Licenses modal (on-device processing note and attributions), and a Settings dropdown for UI language (`English` / `한국어`).
- **Language registry:** `SUPPORTED_LANGUAGES` in `src/shared/protocol.ts` centralizes BCP-47, Whisper, and NLLB-200 codes (currently `ko` and `en`).
- **Offline shell:** Service worker (`gnt-shell-v6`) caches the app shell, manifest, and icons, preserves `transformers-cache` across updates, and fetches unhashed worker scripts (`/ai-worker.js`, `/pcm-worklet.js`, `/manifest.webmanifest`) network-first.

## 5. Project Structure

| Path                  | Responsibility                                                                             |
| --------------------- | ------------------------------------------------------------------------------------------ |
| `src/client/`         | React 19 UI (`App`, `HostView`, `ListenerView`, `QrCode`, `TranscriptFeed`)                |
| `src/client/lib/`     | Audio/VAD, translator facade, TTS queue, WebSocket client, i18n, wake lock                 |
| `src/client/workers/` | On-device AI Web Worker (`ai.worker.ts`) and PCM `AudioWorklet` (`pcm-worklet.ts`)         |
| `src/worker/`         | Cloudflare Worker router (`index.ts`) and `TranslationRoom` DO (`room.ts`)                 |
| `src/shared/`         | Shared protocol validation, hashing, export formatter, and room state logic                |
| `scripts/`            | Pure Bun build (`build.ts`) and local watch server (`dev.ts`)                              |
| `test/`               | Unit and router tests run with `bun test`                                                  |
| `public/`             | SVG/PNG icons, PWA `manifest.webmanifest`, and `_headers` (`Referrer-Policy: no-referrer`) |
