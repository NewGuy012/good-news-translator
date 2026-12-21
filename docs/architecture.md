# Architecture Overview

**Good News Translator** runs speech recognition, translation, and text-to-speech **directly in the browser by default**. Hosts may optionally connect to a local OpenAI-compatible server on the AV booth machine or a host-authenticated Cloudflare Worker proxy for Cloud Backup. Cloudflare Workers and SQLite Durable Objects serve static assets, relay compact JSON messages, and optionally proxy Cloud Backup AI requests.

> For local development and deployment, see [development.md](./development.md). For user instructions, see [README.md](../README.md).

## 1. System Overview

```mermaid
flowchart LR
  subgraph Host["AV Booth / Speaker Browser"]
    Input["Mic / USB Soundboard (85 Hz HPF, 16 kHz)"]
    Vad["Silero VAD Worker + Sermon Chunker"]
    Router["Host Speech Pipeline (Auto Browser Fallback)"]
    AI["On-Device AI Worker (Whisper, HY-MT1.5, NLLB-200)"]
    Input --> Vad --> Router --> AI
  end

  subgraph Local["Optional Local Server (localhost)"]
    LocalAI["llama-server (:8080/v1) · whisper.cpp / mlx-audio (:8081/v1)"]
  end

  subgraph Edge["Cloudflare Edge (Free Tier)"]
    Assets["Static Assets (Hashed PWA + Bundles)"]
    Worker["Worker Router (/api/*, /ws/*)"]
    Proxy["Cloud AI Proxy (/api/ai/*)"]
    DO["TranslationRoom (SQLite Durable Object)"]
    Worker --> DO
    Worker --> Proxy
  end

  subgraph Listeners["Congregation Phones (/r/room)"]
    UI["Bilingual Transcript + Export (.txt / .md)"]
    TTS["SpeechSynthesis or Supertonic 2 TTS"]
  end

  HF["Hugging Face CDN (first load, cached)"] -.-> AI
  HF -.-> Vad
  HF -.-> TTS
  Cloud["Cloud AI Providers (OpenAI, Groq, Gemini, OpenRouter)"]
  Router -. "Optional Local HTTP" .-> LocalAI
  Router -. "Optional Cloud Backup" .-> Proxy --> Cloud
  Host -- "POST /api/rooms + WSS publish" --> Worker
  DO -- "WSS broadcast (Hibernation + Auto-Ping)" --> Listeners
  Assets -. "Direct static delivery" .-> Host
  Assets -. "Direct static delivery" .-> Listeners
```

Static requests bypass the Worker (`run_worker_first: ["/api/*", "/ws/*"]`). Only API calls and WebSocket mutations wake the Worker and Durable Object.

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
  R->>R: O(log N) dedup & trim in SQLite (max 200 rows)
  R-->>L: segment

  H->>R: end or clear
  R-->>L: status (live=false) or cleared
  Note over R: 2-hour inactivity alarm deletes room state when no sockets remain
```

- **Auth without URL secrets:** Host tokens are SHA-256 hashed (`gnt-v1:<roomId>:<passcode>`) and sent in `Sec-WebSocket-Protocol`, never query parameters.
- **Zero-cost keepalive & reconnect:** Clients send exact `PING_FRAME` every 25 s; `setWebSocketAutoResponse` replies `PONG_FRAME` at the edge without waking the DO from hibernation.
- **Idempotent publishing:** Segments are deduplicated via indexed `WHERE id = ?` lookup, trimmed with `DELETE FROM segments WHERE seq <= ?`, and alarm updates are throttled (5 min).

## 3. Sermon Audio & AI Pipeline

All browser AI models download from Hugging Face once and stay cached in browser storage (`env.useBrowserCache = true`).

```mermaid
flowchart TD
  subgraph Capture["1. Sanctuary Speech Capture (Host)"]
    Mic["Mic / USB Soundboard (EC/NS off, Raw Audio disables AGC)"]
    HPF["AudioContext 16 kHz + 85 Hz HPF (+ 7.2 kHz LPF when resampling)"]
    Worklet["AudioWorklet (512-sample / 32 ms PCM frames)"]
    Silero["Silero VAD Worker (64-sample context + 512 frame = 576 input, RMS fallback)"]
    Chunker["Korean SOV Chunker: 900 ms hang · 8 s / 350 ms soft-pause · 16 s cap (450 ms overlap) · flush on Stop"]
    Mic --> HPF --> Worklet --> Silero --> Chunker
  end

  subgraph STT["2. Speech Recognition & Cleanup"]
    Whisper["Browser Whisper Auto (Turbo ~714 MB WebGPU / Small ~249 MB WASM) + startofprev glossary prompt"]
    RemoteSTT["Optional Local (:8081/v1) or Cloud (OpenAI / Groq / Gemini input_audio)"]
    Cleanup["cleanTranscriptText + trimBoundaryOverlap"]
    Chunker --> Whisper --> Cleanup
    Chunker -. "Optional + Auto Fallback" .-> RemoteSTT --> Cleanup
  end

  subgraph Translate["3. Sermon Translation"]
    Chrome["Browser Auto: HY-MT1.5-1.8B (WebGPU q4f16, gated) → Chrome Built-in → NLLB-200 (WASM q8)"]
    RemoteLLM["Optional Local (llama-server :8080/v1) / Cloud LLM (pastoral prompt, starter glossary, strip think)"]
    Cleanup --> Chrome
    Cleanup -. "Optional + Auto Fallback" .-> RemoteLLM
  end

  subgraph Playback["4. Audio Output (Listener, Optional)"]
    Queue["Playback Queue (max 2 queued, drops oldest when behind)"]
    Native["Device SpeechSynthesis (instant)"]
    Neural["Opt-in: Supertonic 2 ONNX (where supported by registry)"]
    Queue --> Native
    Queue --> Neural
  end

  Chrome --> Relay["WebSocket JSON Relay"]
  RemoteLLM --> Relay
  Relay --> Queue
```

## 4. Routes & Key Constraints

| Surface        | Route / Endpoint            | Purpose                                                                      |
| -------------- | --------------------------- | ---------------------------------------------------------------------------- |
| Landing & Join | `/`                         | Preset service buttons with collapsible manual room-code entry               |
| Listener view  | `/r/:roomId`                | Live transcript, wake lock, export, optional TTS                             |
| Host console   | `/host`, `/host/:roomId`    | Room/passcode, Start/End Service, mic/raw audio, AI mode, glossary, QR modal |
| Health check   | `GET /api/health`           | Returns `{ ok: true }`                                                       |
| Claim room     | `POST /api/rooms`           | Validates room/passcode and returns `tokenHash`                              |
| Room status    | `GET /api/rooms/:roomId`    | Returns hosted/live/listener/segment status (`x-host-token` sets `isHost`)   |
| Delete room    | `DELETE /api/rooms/:roomId` | Host-authenticated room deletion (clears state, closes host sockets)         |
| AI config      | `GET /api/ai/config`        | Non-secret Cloud Backup availability and default models                      |
| Cloud STT      | `POST /api/ai/transcribe`   | Host-authenticated OpenAI-compatible STT proxy (4 MB limit, SSRF allowlist)  |
| Cloud LLM      | `POST /api/ai/translate`    | Host-authenticated sermon translation proxy (16 KB limit, SSRF allowlist)    |
| Live relay     | `WS /ws/:roomId`            | Hibernating WebSocket (`?role=host` for booth)                               |

- **Room IDs:** 2–32 lowercase letters, numbers, or hyphens.
- **Bounds:** `16 KB` max WebSocket frame, `2,000` chars max per text/glossary field, `4 KB` max claim body, `128` chars max passcode, `4 MB` max cloud STT upload.
- **Cloud Backup security:** `CLOUD_AI_API_KEY` only activates when `HOST_PASSCODE` is also configured on the Worker, and is strictly bound to `provider: "server"` and `CLOUD_AI_BASE_URL` (default OpenAI) so it is never sent to third-party providers. Host-entered BYOK keys live only in `sessionStorage` and are never stored server-side. Upstream URLs are restricted to allowlisted hosts (`api.openai.com`, `api.groq.com`, `generativelanguage.googleapis.com`, `openrouter.ai`) or exact origin match with `CLOUD_AI_BASE_URL`.
- **Multi-language scaling:** `SUPPORTED_LANGUAGES` in `src/shared/protocol.ts` is the single registry for language names, BCP-47, Whisper, NLLB-200, Supertonic 2 support, and hallucination filters. `UiLang` (`en` / `ko`) is decoupled from translation `Lang`; adding a 3rd language automatically switches Host direction controls to source/target dropdowns.
- **Offline shell & WASM:** Build emits content-hashed worker/worklet/shared chunks (`ai.worker-[hash].js`, `vad.worker-[hash].js`, `pcm-worklet-[hash].js`, `chunk-[hash].js`) and auto-versions `gnt-shell-<hash>` in `sw.js`. `public/_headers` sends `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, and `COOP: same-origin` / `COEP: credentialless` for multi-threaded WASM.

## 5. Project Structure

| Path                  | Responsibility                                                                                             |
| --------------------- | ---------------------------------------------------------------------------------------------------------- |
| `src/client/`         | React 19 UI (`App`, `HostView`, `ListenerView`, `QrCode`, `TranscriptFeed`)                                |
| `src/client/lib/`     | Audio/Silero capture, priority AI client, `host-ai.ts` (settings/remote/pipeline), TTS, WS, i18n           |
| `src/client/workers/` | AI Web Worker (`ai.worker.ts`), Silero VAD worker (`vad.worker.ts`), PCM `AudioWorklet` (`pcm-worklet.ts`) |
| `src/worker/`         | Worker router (`index.ts`), `TranslationRoom` DO (`room.ts`), Cloud AI proxy (`ai-proxy.ts`)               |
| `src/shared/`         | Language registry/protocol (`protocol.ts`), `VadChunker`/WAV/prompts (`ai.ts`), `room-state.ts`            |
| `scripts/`            | Pure Bun build (`build.ts`) with hashed workers/SW cache and local watch server (`dev.ts`)                 |
| `test/`               | Protocol, room state, AI pipeline, and Worker/DO/proxy tests run with `bun test`                           |
| `public/`             | SVG/PNG icons, PWA `manifest.webmanifest`, and `_headers` (`COOP`/`COEP`, `immutable`, `no-referrer`)      |
