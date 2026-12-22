# Architecture & Licensing

**Good News Translator** runs speech recognition, translation, and **Supertonic 3** neural voice synthesis locally on the AV booth machine (Browser WebGPU by default, or optional OpenAI-compatible local servers). **Cloudflare Workers + SQLite Durable Objects** serve the static PWA and relay lightweight captions and transient audio clips to zero-AI congregant phones. No cloud AI providers or API keys are used.

> For user instructions, see [README.md](../README.md).

## 1. System Overview

```mermaid
flowchart LR
  subgraph Booth["AV Booth — Apple Silicon Mac"]
    Mic["Mic / USB Soundboard (85 Hz HPF, 16 kHz)"]
    Vad["Silero VAD Worker + Sermon Chunker"]
    Pipeline["Concurrent 3-Stage Host Pipeline"]
    STT["stt.worker (Whisper Turbo fp16/q4f16 / Large-v3)"]
    MT["Chrome Translator / translate.worker (LFM2.5 / HY-MT / Qwen3)"]
    TTS["tts.worker (Supertonic 3 · M2 default)"]
    Mic --> Vad --> Pipeline
    Pipeline --> STT --> MT --> TTS
  end

  subgraph Local["Optional Local Server (localhost)"]
    LocalAI["llama-server (:8080/v1 · Qwen3-4B / TranslateGemma 3 4B) · whisper-server (:8081/v1) · TTS (:8082/v1)"]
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

Static requests bypass the Worker (`run_worker_first: ["/api/*", "/ws/*"]`); only API calls and WebSockets invoke the Worker and Durable Object.

## 2. Live Room & Audio Relay

Each room ID (for example `sunday`) maps to one `TranslationRoom` SQLite Durable Object.

- **Auth without URL secrets:** Host tokens are SHA-256 hashed (`gnt-v1:<roomId>:<passcode>`) and passed in `Sec-WebSocket-Protocol`, never query parameters.
- **Hibernation keepalive & mobile reconnect:** Clients send `PING_FRAME` every 25 s; `setWebSocketAutoResponse` replies `PONG_FRAME` at the edge without waking the DO. `RoomClient` enforces an 8 s liveness timeout, reconnects on server-initiated `1000` closes (DO eviction/deploy), and probes or reconnects immediately on `visibilitychange` and `online`.
- **Opt-in binary audio:** Listener sockets store `{ role: "listener", audioSub: boolean }` via `serializeAttachment`. Tapping **Start Listening** in Natural Booth Voice mode sends `{ type: "audio_sub", enabled: true }` (and again on reconnect). Host `GNTA` frames (max `512 KB`) are validated by header and magic bytes, never persisted, and forwarded only to subscribed listeners.
- **Idempotent text storage:** Published text segments are deduplicated by `id` and trimmed to `MAX_SEGMENTS = 200`.

## 3. Concurrent 3-Stage Booth Pipeline

Dedicated Web Workers run STT, translation, and TTS concurrently so no stage blocks the others:

| Stage            | Light (Chrome)                          | Moderate — Default (Liquid AI)          | Heavy (HY-MT1.5)                        | Intensive (Qwen3-4B)                       | Local Server (Optional)                                            |
| ---------------- | --------------------------------------- | --------------------------------------- | --------------------------------------- | ------------------------------------------ | ------------------------------------------------------------------ |
| **STT**          | Whisper Turbo (`fp16`/`q4f16`, ~1.5 GB) | Whisper Turbo (`fp16`/`q4f16`, ~1.5 GB) | Whisper Turbo (`fp16`/`q4f16`, ~1.5 GB) | Whisper Large-v3 (`fp16`/`q4f16`, ~1.9 GB) | `POST :8081/v1/audio/transcriptions`                               |
| **Translation**  | Chrome Translator API (0 MB, desktop)   | LFM2.5-1.2B-Instruct (`q4f16`, ~760 MB) | HY-MT1.5-1.8B (`q4f16`, ~1.23 GB)       | Qwen3-4B-Instruct-2507 (`q4f16`, ~2.89 GB) | `POST :8080/v1/chat/completions` (Qwen3-4B or TranslateGemma 3 4B) |
| **Neural TTS**   | Supertonic 3 (~398 MB)                  | Supertonic 3 (~398 MB)                  | Supertonic 3 (~398 MB)                  | Supertonic 3 (~398 MB)                     | Optional `POST :8082/v1/audio/speech` (MP3)                        |
| **Interim text** | Enabled (preemptible)                   | Enabled (preemptible)                   | Enabled (preemptible)                   | Disabled                                   | Enabled (single in-flight, non-latching)                           |

- **Captions before audio:** Translation publishes text JSON immediately with a generated `segmentId`, then enqueues synthesis on `ttsQueue` (cap 2, drops oldest if behind).
- **Audio format (`GNTA`):** Browser Supertonic 3 (default **M2** male) outputs 44.1 kHz mono PCM, downsampled 2:1 to 22.05 kHz and encoded as 4-bit IMA-ADPCM (~11 KB/s, ~55 KB per 5 s sentence). Phones decode in <1 ms to a WAV `Blob` with `preservesPitch = true` and `+0.15×` catch-up when queued. Local Server TTS wraps MP3/MP4 in the same `GNTA` envelope.
- **Sermon context:** All **66 Bible books** (KO ↔ EN) and **65 pastoral/theological terms** are built in. The `system` prompt stays static across turns (topic + topic-matched books + glossary) for KV-cache reuse; referenced Scripture and up to **8 recent bilingual segments** ride in the `user` message. Whole-word matching avoids false positives (e.g., `"facts"` vs `"Acts"`).
- **Auto-fallback:** If any Local Server endpoint fails mid-service, that stage falls back to Browser WebGPU / Supertonic 3 with a banner and **Retry** button.
- **Local Server helper:** `bun run local-ai` starts `whisper-server` + `llama-server` (default `Qwen3-4B-Instruct`; pass `LLM_PRESET=translategemma-4b` and select **TranslateGemma 3 4B** in Settings → AI to test TranslateGemma with its sermon prompt and 4-segment context window).

## 4. Routes & Limits

| Surface           | Route / Endpoint            | Purpose                                                                |
| ----------------- | --------------------------- | ---------------------------------------------------------------------- |
| Listen (Home)     | `/`                         | Preset service buttons and manual room-code entry                      |
| Listener view     | `/r/:roomId`                | Zero-AI captions, wake lock, export, broadcast or device voice TTS     |
| Broadcast console | `/host`, `/host/:roomId`    | Chat-style rooms sidebar, far-left Audio/AI/Glossary rail, studio & QR |
| Health check      | `GET /api/health`           | Returns `{ ok: true }`                                                 |
| Claim room        | `POST /api/rooms`           | Validates room/passcode and returns `tokenHash`                        |
| Room status       | `GET /api/rooms/:roomId`    | Hosted, live, listener, and segment status (`x-host-token` optional)   |
| Delete room       | `DELETE /api/rooms/:roomId` | Host-authenticated room deletion                                       |
| Live relay        | `WS /ws/:roomId`            | Hibernating WebSocket (`?role=host` for booth)                         |

- **Payload limits:** `16 KB` text WS frame, `512 KB` binary `GNTA` frame, `2,000` chars text/glossary, `200` chars sermon topic, `4 KB` claim body, `128` chars passcode.
- **Caching & headers:** Build code-splits `HostView` out of the listener bundle, emits content-hashed workers/chunks, and versions `gnt-shell-<hash>` in `sw.js` (precaching only `/`, `manifest.webmanifest`, and `icon.svg`). `public/_headers` sets `COOP: same-origin`, `COEP: credentialless`, `Referrer-Policy: no-referrer`, and `X-Content-Type-Options: nosniff`.

## 5. Project Structure

| Path                  | Responsibility                                                                                             |
| --------------------- | ---------------------------------------------------------------------------------------------------------- |
| `src/client/`         | React 19 UI (`App`, `HostView`, `ListenerView`, `QrCode`, `TranscriptFeed`)                                |
| `src/client/lib/`     | Worker RPC clients (`ai-client.ts`), audio/Silero capture, `host-ai.ts`, zero-AI `tts.ts`, WS, i18n        |
| `src/client/workers/` | `stt.worker.ts`, `translate.worker.ts`, `tts.worker.ts` (Supertonic 3), `vad.worker.ts`, `pcm-worklet.ts`  |
| `src/worker/`         | Worker router (`index.ts`) and `TranslationRoom` SQLite DO (`room.ts`)                                     |
| `src/shared/`         | Protocol (`protocol.ts`), `audio-codec.ts` (WAV/IMA-ADPCM/`GNTA`), `VadChunker`/glossary/prompts (`ai.ts`) |
| `scripts/`            | Pure Bun build (`build.ts`), local watch server (`dev.ts`), and local AI runner (`local-ai.ts`)            |
| `test/`               | Protocol, codec, glossary, pipeline, room state, and Worker/DO tests (`bun test`)                          |
| `public/`             | Icons, PWA `manifest.webmanifest`, and `_headers`                                                          |

## 6. Licensing & Attributions

© 2026 **Good News Translator**. All rights reserved for original project code unless a `LICENSE` file is added. Third-party models and software use their own licenses:

### On-Device AI Models (AV Booth Host Only)

| Model                                                                                                                                                                             | Creator / Port                 | License                               |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ | ------------------------------------- |
| [`whisper-large-v3-turbo`](https://huggingface.co/onnx-community/whisper-large-v3-turbo) / [`whisper-large-v3-ONNX`](https://huggingface.co/onnx-community/whisper-large-v3-ONNX) | OpenAI / `onnx-community`      | MIT / Apache-2.0                      |
| [Chrome Translator API](https://developer.chrome.com/docs/ai/translator-api)                                                                                                      | Google                         | Chrome Built-in AI                    |
| [`LFM2.5-1.2B-Instruct-ONNX`](https://huggingface.co/LiquidAI/LFM2.5-1.2B-Instruct-ONNX)                                                                                          | Liquid AI                      | **LFM Open License v1.0**             |
| [`HY-MT1.5-1.8B-ONNX`](https://huggingface.co/onnx-community/HY-MT1.5-1.8B-ONNX)                                                                                                  | Tencent / `onnx-community`     | **Tencent Hunyuan Community License** |
| [`Qwen3-4B-Instruct-2507-ONNX`](https://huggingface.co/onnx-community/Qwen3-4B-Instruct-2507-ONNX)                                                                                | Alibaba / `onnx-community`     | Apache-2.0                            |
| [`TranslateGemma 3 4B (GGUF)`](https://huggingface.co/mradermacher/translategemma-4b-it-GGUF) _(Optional Local Server)_                                                           | Google / `mradermacher`        | **Gemma Terms of Use**                |
| [`silero-vad`](https://huggingface.co/onnx-community/silero-vad)                                                                                                                  | Silero Team / `onnx-community` | MIT                                   |
| [`supertonic-3`](https://huggingface.co/Supertone/supertonic-3)                                                                                                                   | Supertone                      | **OpenRAIL-M**                        |

> Optional phone **Device Voice** fallback (`speechSynthesis`) follows browser/OS terms. `LFM2.5-1.2B-Instruct` uses LFM Open License v1.0 (free for non-profits and organizations under \$10M annual revenue). `HY-MT1.5-1.8B` is licensed under the Tencent Hunyuan Community License. `TranslateGemma 3 4B` is subject to the Gemma Terms of Use. `supertonic-3` is released under OpenRAIL-M responsible-use terms.

### Open-Source Software

| Software                                                                                                                                               | License           |
| ------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------- |
| [`react`](https://react.dev), `react-dom`, [`onnxruntime-web`](https://onnxruntime.ai), [`uqr`](https://github.com/unjs/uqr), [`bun`](https://bun.com) | MIT               |
| [`@huggingface/transformers`](https://huggingface.co/docs/transformers.js)                                                                             | Apache-2.0        |
| [`wrangler`](https://developers.cloudflare.com/workers/wrangler/)                                                                                      | MIT OR Apache-2.0 |
