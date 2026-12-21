# Architecture Overview

**Good News Translator** runs speech recognition, translation, and **Supertonic 3** neural voice synthesis **locally on the AV booth machine** (Browser WebGPU by default, or optional OpenAI-compatible local servers on Apple Silicon). **Cloudflare Workers + SQLite Durable Objects** serve the static PWA and relay lightweight JSON captions and transient compressed audio clips to zero-AI congregant phones. There are no third-party Cloud AI providers or API keys anywhere in the stack.

> For local development and Apple Silicon recipes, see [development.md](./development.md). For user instructions, see [README.md](../README.md).

## 1. System Overview

```mermaid
flowchart LR
  subgraph Booth["AV Booth — Apple Silicon Mac"]
    Mic["Mic / USB Soundboard (85 Hz HPF, 16 kHz)"]
    Vad["Silero VAD Worker + Sermon Chunker"]
    Pipeline["Concurrent 3-Stage Host Pipeline"]
    STT["stt.worker (Whisper Turbo fp16 / Large-v3)"]
    MT["translate.worker (HY-MT1.5-1.8B / Qwen3-4B)"]
    TTS["tts.worker (Supertonic 3 · M3 male default)"]
    Mic --> Vad --> Pipeline
    Pipeline --> STT --> MT --> TTS
  end

  subgraph Local["Optional Local Server (localhost)"]
    LocalAI["llama-server (:8080/v1) · whisper-server (:8081/v1) · optional TTS (:8082/v1)"]
  end

  subgraph Edge["Cloudflare Edge (Free Tier)"]
    Assets["Static Assets (Hashed PWA + Workers)"]
    Worker["Worker Router (/api/rooms*, /ws/*)"]
    DO["TranslationRoom (SQLite DO · transient audio relay)"]
    Worker --> DO
  end

  subgraph Phones["Congregation Phones (/r/room) — Zero AI"]
    UI["Bilingual Captions + Export (.txt / .md)"]
    Audio["Unlocked <audio> Player (IMA-ADPCM / MP3) + Device Voice Fallback"]
  end

  HF["Hugging Face CDN (first load on booth, cached)"] -.-> STT
  HF -.-> MT
  HF -.-> TTS
  HF -.-> Vad
  Pipeline -. "Optional Local HTTP" .-> LocalAI
  MT -- "1. Text JSON (immediate)" --> Worker
  TTS -- "2. Binary GNTA clip (~55 KB, async)" --> Worker
  DO -- "Text to all listeners" --> UI
  DO -- "Binary audio only to audio_sub=true" --> Audio
  Assets -. "Direct static delivery" .-> Booth
  Assets -. "Direct static delivery" .-> Phones
```

Static requests bypass the Worker (`run_worker_first: ["/api/*", "/ws/*"]`). Only room API calls and WebSocket messages wake the Worker and Durable Object.

## 2. Live Room & Audio Relay Flow

Each room ID (for example `sunday`) maps to one `TranslationRoom` SQLite Durable Object.

- **Auth without URL secrets:** Host tokens are SHA-256 hashed (`gnt-v1:<roomId>:<passcode>`) and sent in `Sec-WebSocket-Protocol`, never query parameters.
- **Zero-cost keepalive & reconnect:** Clients send exact `PING_FRAME` every 25 s; `setWebSocketAutoResponse` replies `PONG_FRAME` at the edge without waking the DO from hibernation.
- **Opt-in transient binary audio:** Listener sockets store `{ role: "listener", audioSub: boolean }` via `serializeAttachment`. When a phone taps **Start Listening** in Natural Booth Voice mode (and on every reconnect), it sends `{ type: "audio_sub", enabled: true }`. Authenticated host binary `GNTA` frames (max `512 KB`) are validated by header and magic bytes, never written to SQLite, and forwarded **only** to sockets with `audioSub === true`.
- **Idempotent text persistence:** Published text segments are deduplicated via indexed `WHERE id = ?` lookup and trimmed to `MAX_SEGMENTS = 200`.

## 3. Concurrent 3-Stage Booth Pipeline

Three dedicated Web Workers run concurrently so Whisper STT, LLM translation, and Supertonic 3 TTS never contend on the same queue or heap:

| Stage            | Browser WebGPU — Balanced                       | Browser WebGPU — High Accuracy                  | Local Server (Optional)                     |
| ---------------- | ----------------------------------------------- | ----------------------------------------------- | ------------------------------------------- |
| **STT**          | Whisper Large-v3 Turbo (`fp16`, ~1.6 GB)        | Whisper Large-v3 (`fp16`/`q4f16`, ~1.9 GB)      | `POST :8081/v1/audio/transcriptions`        |
| **Translation**  | HY-MT1.5-1.8B (`q4f16`, ~1.2 GB)                | Qwen3-4B-Instruct-2507 (`q4f16`, ~2.9 GB)       | `POST :8080/v1/chat/completions`            |
| **Neural TTS**   | Supertonic 3 (`onnxruntime-web`, ~398 MB, `M3`) | Supertonic 3 (`onnxruntime-web`, ~398 MB, `M3`) | Optional `POST :8082/v1/audio/speech` (MP3) |
| **Interim text** | Enabled (low-priority preemptible queue)        | Disabled                                        | Enabled (single in-flight, non-latching)    |

- **Zero TTS delay on captions:** `translateQueue` publishes the translated text JSON segment immediately with a generated `segmentId`, then enqueues synthesis on `ttsQueue` (cap 2, drops oldest when behind).
- **Audio wire format (`GNTA`):** Browser Supertonic 3 outputs 44.1 kHz mono PCM, which is 2:1 anti-alias downsampled to 22.05 kHz and encoded with zero-dependency 4-bit IMA-ADPCM (~11 KB/s, ~55 KB per 5 s sentence). Phones decode in <1 ms into a standard WAV `Blob` played on a gesture-unlocked `<audio>` element with `preservesPitch = true` and gentle `+0.15×` catch-up when queued. Local Server TTS streams native MP3/MP4 directly inside the same `GNTA` envelope.
- **Sermon context & KV-cache reuse:** All **66 Bible books** (KO ↔ EN) and **~60 core pastoral/theological terms** are built in. The `system` prompt stays static across turns (topic + topic-matched books + glossary) for LLM KV-cache reuse; turn-referenced Scripture books and up to **8 recent bilingual segments** ride in the `user` message. Whole-word matching prevents English false positives (e.g., `"facts"` vs `"Acts"`).
- **Auto-fallback:** If a Local Server STT, LLM, or TTS endpoint fails, that stage latches to Browser WebGPU and displays a warning banner with a **Retry** button.

## 4. Routes & Key Constraints

| Surface        | Route / Endpoint            | Purpose                                                               |
| -------------- | --------------------------- | --------------------------------------------------------------------- |
| Landing & Join | `/`                         | Preset service buttons with collapsible manual room-code entry        |
| Listener view  | `/r/:roomId`                | Zero-AI live captions, wake lock, export, broadcast/device voice TTS  |
| Host console   | `/host`, `/host/:roomId`    | Room/passcode, Start/End Service, 2 modes, 2 presets, voice, topic    |
| Health check   | `GET /api/health`           | Returns `{ ok: true }`                                                |
| Claim room     | `POST /api/rooms`           | Validates room/passcode and returns `tokenHash`                       |
| Room status    | `GET /api/rooms/:roomId`    | Returns hosted/live/listener/segment status (`x-host-token` optional) |
| Delete room    | `DELETE /api/rooms/:roomId` | Host-authenticated room deletion                                      |
| Live relay     | `WS /ws/:roomId`            | Hibernating WebSocket (`?role=host` for booth)                        |

- **Bounds:** `16 KB` max text WS frame, `512 KB` max binary `GNTA` audio frame, `2,000` chars max per text/glossary field, `200` chars max sermon topic, `4 KB` max claim body, `128` chars max passcode.
- **Offline shell & WASM:** Build emits content-hashed workers (`stt.worker-[hash].js`, `translate.worker-[hash].js`, `tts.worker-[hash].js`, `vad.worker-[hash].js`, `pcm-worklet-[hash].js`, `chunk-[hash].js`) and auto-versions `gnt-shell-<hash>` in `sw.js`. `public/_headers` sends `COOP: same-origin` / `COEP: credentialless`, `Referrer-Policy: no-referrer`, and `X-Content-Type-Options: nosniff`.

## 5. Project Structure

| Path                  | Responsibility                                                                                             |
| --------------------- | ---------------------------------------------------------------------------------------------------------- |
| `src/client/`         | React 19 UI (`App`, `HostView`, `ListenerView`, `QrCode`, `TranscriptFeed`)                                |
| `src/client/lib/`     | Typed worker RPC clients (`ai-client.ts`), audio/Silero capture, `host-ai.ts`, zero-AI `tts.ts`, WS, i18n  |
| `src/client/workers/` | `stt.worker.ts`, `translate.worker.ts`, `tts.worker.ts` (Supertonic 3), `vad.worker.ts`, `pcm-worklet.ts`  |
| `src/worker/`         | Worker router (`index.ts`) and `TranslationRoom` SQLite DO (`room.ts`)                                     |
| `src/shared/`         | Protocol (`protocol.ts`), `audio-codec.ts` (WAV/IMA-ADPCM/`GNTA`), `VadChunker`/glossary/prompts (`ai.ts`) |
| `scripts/`            | Pure Bun build (`build.ts`) with hashed workers/SW cache and local watch server (`dev.ts`)                 |
| `test/`               | Protocol, audio codec, glossary/prompt, pipeline, room state, and Worker/DO tests run with `bun test`      |
| `public/`             | SVG/PNG icons, PWA `manifest.webmanifest`, and `_headers` (`COOP`/`COEP`, `immutable`, `no-referrer`)      |
