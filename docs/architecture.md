# Architecture & Licensing

**Good News Translator** runs speech recognition and translation locally on the AV booth computer (Browser WebGPU by default, or optional OpenAI-compatible local servers). **Cloudflare Workers + SQLite Durable Objects** serve the app and relay live captions to congregant phones, which read translations aloud using their built-in `speechSynthesis` voice and run no AI models.

> See also: [README](../README.md) · [Benchmarks](./benchmark.md) · [Roadmap](./roadmap.md)

## System Overview

```mermaid
flowchart LR
  subgraph Booth["AV Booth Computer"]
    Mic["Mic / Soundboard (85 Hz HPF)"]
    VAD["Silero VAD + Chunker"]
    STT["STT (Whisper)"]
    MT["Translate (Chrome / LLM)"]
    Mic --> VAD --> STT --> MT
  end

  Local["Optional Local Server (:8080 / :8081)"]

  subgraph Edge["Cloudflare Edge"]
    Assets["Static PWA & Workers"]
    Worker["Worker (/api/*, /ws/*)"]
    DO["TranslationRoom (SQLite DO)"]
    Worker --> DO
  end

  subgraph Phones["Congregant Phones (No AI)"]
    UI["Live Captions & Export"]
    Audio["Device Voice (speechSynthesis)"]
  end

  STT -. "optional" .-> Local
  MT -. "optional" .-> Local
  MT -- "Caption JSON" --> Worker
  DO -- "Text to all listeners" --> UI
  UI --> Audio
  Assets -. "Static files" .-> Booth
  Assets -. "Static files" .-> Phones
```

Static requests bypass the Worker (`run_worker_first: ["/api/*", "/ws/*"]`), so only API calls and WebSockets invoke the Worker and Durable Object.

## Booth AI Pipeline

Audio capture applies an 85 Hz high-pass filter (plus a 7.2 kHz anti-aliasing low-pass filter when resampling from >16 kHz) to 16 kHz mono 32 ms frames. **Silero VAD** (WASM via `PreTrainedModel` + `PretrainedConfig`, with RMS fallback until loaded) segments speech using ~0.7 s pause tolerance (`700 ms`), ~8 s soft split (`350 ms` pause), ~16 s hard cap (~0.45 s overlap), and ~2 s interim previews.

Dedicated Web Workers run STT and translation concurrently:

| Stage            | Light (Chrome)               | Moderate                 | Heavy — Default                   | Local Server (Optional)              |
| ---------------- | ---------------------------- | ------------------------ | --------------------------------- | ------------------------------------ |
| **STT**          | Whisper Turbo (~1.47 GB)     | Whisper Turbo (~1.47 GB) | Whisper Turbo (~1.47 GB)          | `POST :8081/v1/audio/transcriptions` |
| **Translation**  | Chrome Translator API (0 MB) | HY-MT1.5-1.8B (~1.23 GB) | Qwen3-4B-Instruct-2507 (~2.89 GB) | `POST :8080/v1/chat/completions`     |
| **Interim text** | On (preemptible)             | On (preemptible)         | On (preemptible)                  | On (single in-flight)                |

_WebGPU precision:_ Whisper uses `fp16` encoder + `q4f16` decoder when `shader-f16` is available (else `q4`); `HY-MT1.5` and `Qwen3-4B` use `q4f16` (else `q4`).

- **Korean SOV clause buffering:** Incomplete Korean fragments ending on particles, connectives, or modifiers are held briefly (up to `2` chunks / `160` chars, `1.8 s` timer) in the `Listening…` interim slot until the verb arrives, or flushed on mic stop / direction switch.
- **Queuing & playback:** `SerialQueue` caps pending work at 4 STT and 4 translate jobs (dropping oldest when behind). Phones use native `speechSynthesis` (preferring Enhanced/Premium/Neural/Natural/Siri/Google voices) with ≤160-char chunking, retained utterance refs, 60 ms cancel settle delay, 5 s `resume()` checks, a 6-line backlog cap, and `+0.15×` catch-up boost at 2+ queued (max `1.5×`).
- **Sermon context & glossary:** Includes all **66 Bible books** (KO ↔ EN) and **114 church terms** (spacing-tolerant Korean matching, plural/possessive English matching), plus custom terms and overrides.
  - **STT prompting & cleanup:** Whisper receives a 180-char punctuated prompt (fits inside WebGPU's 160-token and `whisper.cpp`'s 224-token caps): ~56-char recent tail, language-matched topic (Hangul topic prose skipped in `en` mode), custom terms, topic-matched Bible books, and biblical homophones. Cohere Transcribe 2.0 ignores `prompt`. All backends pass through `cleanTranscriptText` and context/topic-gated `applyConservativeSttCorrections`.
  - **Translation prompts:** Context-aware LLMs (`Gemma 4 26B-A4B`, `Qwen3-4B`) keep rules and background sermon topic static in `system` for KV-cache reuse, passing the **1 most recent bilingual segment** plus up to 16 matched current-line terms (longest-first) in `user`. `HY-MT1.5-1.8B` stays stateless with Tencent's English `XX<=>XX` template and up to 16 matched terms. Output length is bounded dynamically (`computeMaxTranslationTokens`, 64–384 tokens).
- **Automatic fallback:** If Chrome Translator is unavailable or fails, `Light` falls back to **HY-MT1.5-1.8B**. If a Local Server endpoint fails mid-service, that stage falls back to Browser WebGPU with a **Retry** banner.

### Local Server Helper (`bun run local-ai`)

Starts local STT (`:8081`) and translation LLM (`:8080`, `q8_0` KV cache, `--cache-reuse 256`, `-c 4096`, `-fa on`, plus `--swa-full` for Gemma 4) behind a loopback CORS / Private Network Access proxy (`CORS_ORIGINS`):

| Env Var      | Presets                                                                                                                                                                    | Default                 |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| `STT_PRESET` | `cohere-transcribe-2.0` (`llama-server`, `--temp 0`), `cohere-transcribe-2.0-nano`, `whisper-large-v3-turbo` (`q8_0` + Silero VAD v6.2), `whisper-large-v3` (`q5_0` + VAD) | `cohere-transcribe-2.0` |
| `LLM_PRESET` | `gemma4-26b-a4b` (`UD-IQ4_XS`, best for 24 GB Macs), `qwen3-4b` (`Q4_K_M`, fastest for 8–16 GB)                                                                            | `gemma4-26b-a4b`        |

Custom `translategemma` model names entered in `Local LLM model` still support TranslateGemma prompting and strict-Jinja fallback. Use `bun run eval-stt` and `bun run eval-translation` to compare models and prompts side by side.

## Live Room & Relay

Each room ID (e.g. `sunday`) maps to one `TranslationRoom` SQLite Durable Object.

- **Auth:** Passcodes are SHA-256 hashed (`gnt-v1:<roomId>:<passcode>`). WebSockets pass the hash via `Sec-WebSocket-Protocol` (`gnt-v1`, `auth.<hash>`); HTTP calls use `x-host-token`. Deployers may set an optional `HOST_PASSCODE` Worker secret.
- **Hibernation & reconnect:** Clients ping every 25 s; the DO auto-replies `pong` at the edge without waking from hibernation. `RoomClient` enforces an 8 s pong timeout (4 s on wake), backs off up to 10 s, stops only on `4000–4999` auth/deletion closes (or host health-probe confirmation), and wakes immediately on `visibilitychange` / `online`.
- **Persistence & cleanup:** Segments are deduplicated by `id`, capped at **200** per room, and cleared by a DO alarm after **2 hours** of inactivity with no host connected. Binary WebSocket frames are rejected.

## Routes, Limits & Caching

| Surface           | Route / Endpoint            | Purpose                                                                            |
| ----------------- | --------------------------- | ---------------------------------------------------------------------------------- |
| Listen (Home)     | `/`                         | Preset service cards and collapsible manual Room ID join                           |
| Listener view     | `/r/:roomId`                | No-AI captions, wake lock, compact dock (display, audio, QR, export), Device Voice |
| Broadcast console | `/host`, `/host/:roomId`    | Collapsible icon rail, resizable sidebar, live studio, text input, QR share        |
| Health check      | `GET /api/health`           | Returns `{ ok: true }`                                                             |
| Claim room        | `POST /api/rooms`           | Validates room/passcode and returns `tokenHash`                                    |
| Room status       | `GET /api/rooms/:roomId`    | Returns hosted/live/listener/segment/timestamp status                              |
| Delete room       | `DELETE /api/rooms/:roomId` | Host-authenticated deletion (closes host sockets, clears storage)                  |
| Live relay        | `WS /ws/:roomId`            | Hibernating WebSocket (`?role=host` for booth)                                     |

- **Limits:** `16 KB` text WS frame, `2,000` chars text/glossary, `200` chars topic, `64` chars ID, `4 KB` claim body, `128` chars passcode, `200` segments, `2 h` idle TTL.
- **Caching & headers:** `bun run build` code-splits `HostView` out of the listener bundle, outputs content-hashed workers/chunks, and versions `sw.js` as `gnt-shell-<hash>` (precaching `/`, `manifest.webmanifest`, and `icon.svg`). `public/_headers` sets `COOP: same-origin`, `COEP: credentialless`, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, `no-cache` on `/sw.js` and `/index.html`, and immutable 1-year caching on hashed assets.

## Project Structure

| Path                  | Responsibility                                                                                                               |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `src/client/`         | React 19 UI (`App`, `HostView`, `ListenerView`, `ListenerDock`, `QrCode`, `TranscriptFeed`, `sw.ts`)                         |
| `src/client/lib/`     | Worker RPC, audio/VAD capture, Chrome Translator, pipeline, WS client, TTS, wake lock, i18n                                  |
| `src/client/workers/` | `stt`, `translate`, `vad` (Silero), `pcm-worklet`, `worker-utils`                                                            |
| `src/worker/`         | Cloudflare Worker router (`index.ts`) and `TranslationRoom` DO (`room.ts`)                                                   |
| `src/shared/`         | Protocol, `audio-codec` (WAV), `ai` (VAD/glossary/prompts), `room-state`                                                     |
| `scripts/`            | `build.ts`, `dev.ts`, `local-ai.ts`, eval harnesses (`eval-stt*`, `eval-translation.ts`, `eval-suite.ts`, `eval-metrics.ts`) |
| `test/`               | `bun test` suites (`ai-pipeline`, `eval-metrics`, `mobile-client`, `protocol`, `room-state`, `worker`)                       |
| `public/`             | Icons, `manifest.webmanifest`, and `_headers`                                                                                |

## Licensing & Attributions

© 2026 **Good News Translator**. Original project code is all rights reserved unless a `LICENSE` file is added. Third-party models and libraries carry their own licenses:

### AI Models (Booth Host Only)

| Model                                                                                                                                                                     | Creator / Port                         | License                               |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- | ------------------------------------- |
| [`whisper-large-v3-turbo`](https://huggingface.co/onnx-community/whisper-large-v3-turbo) / `whisper-large-v3` _(Local Server)_                                            | OpenAI / `onnx-community` / `ggml`     | MIT / Apache-2.0                      |
| [`Cohere Transcribe 2.0 / Nano (GGUF)`](https://huggingface.co/ggml-org/cohere-transcribe-2.0-GGUF) _(Local Server)_                                                      | Cohere Labs / `ggml-org`               | Apache-2.0                            |
| [Chrome Translator API](https://developer.chrome.com/docs/ai/translator-api)                                                                                              | Google                                 | Chrome Built-in AI                    |
| [`HY-MT1.5-1.8B-ONNX`](https://huggingface.co/onnx-community/HY-MT1.5-1.8B-ONNX)                                                                                          | Tencent / `onnx-community`             | **Tencent Hunyuan Community License** |
| [`Qwen3-4B-Instruct-2507-ONNX`](https://huggingface.co/onnx-community/Qwen3-4B-Instruct-2507-ONNX) / [`GGUF`](https://huggingface.co/unsloth/Qwen3-4B-Instruct-2507-GGUF) | Alibaba / `onnx-community` / `unsloth` | Apache-2.0                            |
| [`Gemma 4 26B-A4B (GGUF)`](https://huggingface.co/unsloth/gemma-4-26B-A4B-it-GGUF) _(Local Server)_                                                                       | Google / `unsloth`                     | Apache-2.0                            |
| [`silero-vad`](https://huggingface.co/onnx-community/silero-vad)                                                                                                          | Silero Team / `onnx-community`         | MIT                                   |

> Phone **Device Voice** (`speechSynthesis`) follows browser/OS terms. `HY-MT1.5-1.8B` uses the Tencent Hunyuan Community License.

### Open-Source Software

| Software                                                                                                                                               | License           |
| ------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------- |
| [`react`](https://react.dev), `react-dom`, [`onnxruntime-web`](https://onnxruntime.ai), [`uqr`](https://github.com/unjs/uqr), [`bun`](https://bun.com) | MIT               |
| [`@huggingface/transformers`](https://huggingface.co/docs/transformers.js)                                                                             | Apache-2.0        |
| [`wrangler`](https://developers.cloudflare.com/workers/wrangler/)                                                                                      | MIT OR Apache-2.0 |
