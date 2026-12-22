# Architecture & Licensing

**Good News Translator** runs speech recognition and translation locally on the AV booth computer (Browser WebGPU by default, or optional OpenAI-compatible local servers). **Cloudflare Workers + SQLite Durable Objects** serve the app and relay live captions to congregant phones, which speak translations aloud using their built-in `speechSynthesis` voice and run no AI models.

> For setup and usage instructions, see [README.md](../README.md).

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

Speech capture applies an 85 Hz high-pass filter (plus a 7.2 kHz anti-aliasing low-pass filter when resampling from >16 kHz) to 16 kHz mono 32 ms frames. **Silero VAD** (WASM, with RMS fallback until loaded) segments speech using a ~0.9 s pause tolerance, ~8 s soft split, ~16 s hard cap (~0.45 s overlap), and ~2 s interim previews.

Dedicated Web Workers run STT and translation concurrently:

| Stage            | Light (Chrome)               | Moderate — Default       | Heavy                             | Intensive                         | Local Server (Optional)              |
| ---------------- | ---------------------------- | ------------------------ | --------------------------------- | --------------------------------- | ------------------------------------ |
| **STT**          | Whisper Turbo (~1.47 GB)     | Whisper Turbo (~1.47 GB) | Whisper Turbo (~1.47 GB)          | Whisper Turbo (~1.47 GB)          | `POST :8081/v1/audio/transcriptions` |
| **Translation**  | Chrome Translator API (0 MB) | HY-MT1.5-1.8B (~1.23 GB) | TranslateGemma 3 4B (~3.09 GB q4) | Qwen3-4B-Instruct-2507 (~2.89 GB) | `POST :8080/v1/chat/completions`     |
| **Interim text** | On (preemptible)             | On (preemptible)         | On (preemptible)                  | On (preemptible)                  | On (single in-flight)                |

_WebGPU precision:_ Whisper uses `fp16` encoder + `q4f16` decoder when `shader-f16` is available (else `q4`); `HY-MT1.5` and `Qwen3-4B` use `q4f16` (else `q4`); `TranslateGemma 3 4B` uses `q4` to avoid Gemma 3 WebGPU FP16 overflow.

- **Korean SOV clause-completion buffering:** Incomplete Korean fragments ending on particles, connectives, or modifiers are held briefly (up to `2` chunks / `160` chars, `1.8 s` safety timer) and shown in the live `Listening…` interim slot until the predicate arrives (or mic stops / direction switches), preventing choppy mid-sentence translations.
- **Pipeline queuing:** Translations publish with a `segmentId` (`SerialQueue` caps: 4 STT, 4 translate; drops oldest when behind).
- **Device voice playback:** Phones use native `speechSynthesis` (preferring Enhanced/Premium/Neural/Natural/Siri/Google voices) with sentence/clause chunking (≤160 chars), retained utterance references, cancel-to-speak settle delay, periodic `resume()` checks, a 6-line backlog cap, and `+0.15×` catch-up boost when 2+ lines are queued (max `1.5×`).
- **Sermon context & glossary:** All **66 Bible books** (KO ↔ EN) and **~100 church terms** are built in (with spacing-tolerant Korean matching), plus custom terms and overrides.
  - **Whisper STT** gets a 400-char prompt: sermon topic → topic-matched Bible books → custom terms → built-in terms + recent source tail (160 chars).
  - **Context-aware LLMs** (`Gemma 4 26B-A4B`, `Qwen3-4B`, `EXAONE 3.5 7.8B`, `Kanana 1.5 8B`, `Qwen 3.5 9B`) keep concise rules and background sermon topic static in the `system` message for KV-cache reuse, passing up to **2 recent bilingual segments** followed by matched current-line terms (up to 16, longest-first with whole-word English matching) in the `user` turn for low prefill latency.
  - **HY-MT1.5-1.8B** stays stateless with up to 16 matched current-line terms using Tencent's English-only `XX<=>XX` template.
  - **TranslateGemma 3 4B / 12B** uses the official structured content array (`source_lang_code`/`target_lang_code`) in Browser WebGPU mode, and a lean single-turn contextual prompt (up to **2 recent segments**) in Local Server mode via a pass-through Gemma Jinja template (auto-switching to structured arrays + `chat_template_kwargs` if an external `llama-server --jinja` template requires it).
- **Automatic fallback:** If Chrome Translator is unavailable or fails, Light falls back to **HY-MT1.5-1.8B**. If a Local Server endpoint fails mid-service, that stage falls back to Browser WebGPU with a **Retry** banner.
- **Local Server helper:** `bun run local-ai` launches `whisper-server` (`ggml-large-v3-turbo-q5_0.bin`) and `llama-server` (`--no-mmproj`, `-fa on`, `-np 1`, `--cache-reuse 256`, `q8_0` KV cache) behind a loopback CORS/Private Network Access proxy (`CORS_ORIGINS`) on `:8081` and `:8080`. Supported `LLM_PRESET` values: `gemma4-26b-a4b` (default, best for 24 GB Macs), `qwen3-4b` (fastest, 8–16 GB), `exaone35-7.8b`, `kanana15-8b`, `qwen35-9b`, `translategemma-12b`, `translategemma-4b`. Run `bun run eval-translation` to benchmark models and prompts side-by-side.

## Live Room & Relay

Each room ID (e.g. `sunday`) maps to one `TranslationRoom` SQLite Durable Object.

- **Auth:** Passcodes are SHA-256 hashed (`gnt-v1:<roomId>:<passcode>`). WebSockets send the hash in `Sec-WebSocket-Protocol` (`gnt-v1`, `auth.<hash>`); HTTP calls use `x-host-token`. Deployers may also set an optional `HOST_PASSCODE` Worker secret.
- **Hibernation & reconnect:** Clients ping every 25 s; the DO auto-replies `pong` at the edge without waking from hibernation. `RoomClient` enforces an 8 s pong timeout (4 s on tab wake), uses exponential backoff up to 10 s, stops only on `4000–4999` auth/deletion closes (or host health-probe confirmation), and wakes immediately on `visibilitychange` / `online`.
- **Persistence & cleanup:** Text segments are deduplicated by `id`, capped at **200** per room, and automatically cleared by a DO alarm after **2 hours** of inactivity with no host connected. Binary WebSocket frames are rejected.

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
- **Caching & security headers:** `bun run build` code-splits `HostView` out of the listener bundle, outputs content-hashed workers/chunks, and versions `sw.js` as `gnt-shell-<hash>` (precaching `/`, `manifest.webmanifest`, and `icon.svg`). `public/_headers` sets `COOP: same-origin`, `COEP: credentialless`, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, `no-cache` on `/sw.js` and `/index.html`, and immutable 1-year caching on hashed assets.

## Project Structure

| Path                  | Responsibility                                                                                       |
| --------------------- | ---------------------------------------------------------------------------------------------------- |
| `src/client/`         | React 19 UI (`App`, `HostView`, `ListenerView`, `ListenerDock`, `QrCode`, `TranscriptFeed`, `sw.ts`) |
| `src/client/lib/`     | Worker RPC, audio/VAD capture, Chrome Translator, pipeline, WS client, TTS, wake lock, i18n          |
| `src/client/workers/` | `stt`, `translate`, `vad` (Silero), `pcm-worklet`, `worker-utils`                                    |
| `src/worker/`         | Cloudflare Worker router (`index.ts`) and `TranslationRoom` DO (`room.ts`)                           |
| `src/shared/`         | Protocol, `audio-codec` (WAV), `ai` (VAD/glossary/prompts), `room-state`                             |
| `scripts/`            | Bun build (`build.ts`), local dev (`dev.ts`), local AI (`local-ai.ts`), eval (`eval-translation.ts`) |
| `test/`               | `bun test` suites (protocol, codec, glossary, pipeline, mobile client, room state, Worker/DO)        |
| `public/`             | Icons, `manifest.webmanifest`, and `_headers`                                                        |

## Licensing & Attributions

© 2026 **Good News Translator**. Original project code is all rights reserved unless a `LICENSE` file is added. Third-party models and libraries carry their own licenses:

### AI Models (Booth Host Only)

| Model                                                                                                                                                                                    | Creator / Port                             | License                               |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ | ------------------------------------- |
| [`whisper-large-v3-turbo`](https://huggingface.co/onnx-community/whisper-large-v3-turbo)                                                                                                 | OpenAI / `onnx-community`                  | MIT / Apache-2.0                      |
| [Chrome Translator API](https://developer.chrome.com/docs/ai/translator-api)                                                                                                             | Google                                     | Chrome Built-in AI                    |
| [`HY-MT1.5-1.8B-ONNX`](https://huggingface.co/onnx-community/HY-MT1.5-1.8B-ONNX)                                                                                                         | Tencent / `onnx-community`                 | **Tencent Hunyuan Community License** |
| [`Qwen3-4B-Instruct-2507-ONNX`](https://huggingface.co/onnx-community/Qwen3-4B-Instruct-2507-ONNX) / [`GGUF`](https://huggingface.co/unsloth/Qwen3-4B-Instruct-2507-GGUF)                | Alibaba / `onnx-community` / `unsloth`     | Apache-2.0                            |
| [`TranslateGemma 3 4B (ONNX)`](https://huggingface.co/onnx-community/translategemma-text-4b-it-ONNX) / [`12B (GGUF)`](https://huggingface.co/mradermacher/translategemma-12b-it-i1-GGUF) | Google / `onnx-community` / `mradermacher` | **Gemma Terms of Use**                |
| [`Gemma 4 26B-A4B (GGUF)`](https://huggingface.co/unsloth/gemma-4-26B-A4B-it-GGUF) _(Local Server)_                                                                                      | Google / `unsloth`                         | Apache-2.0                            |
| [`Qwen 3.5 9B (GGUF)`](https://huggingface.co/unsloth/Qwen3.5-9B-GGUF) _(Local Server)_                                                                                                  | Alibaba / `unsloth`                        | Apache-2.0                            |
| [`EXAONE 3.5 7.8B (GGUF)`](https://huggingface.co/LGAI-EXAONE/EXAONE-3.5-7.8B-Instruct-GGUF) _(Local Server)_                                                                            | LG AI Research                             | **EXAONE 1.1 - NC**                   |
| [`Kanana 1.5 8B (GGUF)`](https://huggingface.co/mradermacher/kanana-1.5-8b-instruct-2505-i1-GGUF) _(Local Server)_                                                                       | Kakao / `mradermacher`                     | Apache-2.0                            |
| [`silero-vad`](https://huggingface.co/onnx-community/silero-vad)                                                                                                                         | Silero Team / `onnx-community`             | MIT                                   |

> Phone **Device Voice** (`speechSynthesis`) follows browser/OS terms. `HY-MT1.5-1.8B` uses the Tencent Hunyuan Community License, `TranslateGemma 3 4B / 12B` use the Gemma Terms of Use, and `EXAONE 3.5 7.8B` uses EXAONE AI Model License Agreement 1.1 - NC (non-commercial / research use).

### Open-Source Software

| Software                                                                                                                                               | License           |
| ------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------- |
| [`react`](https://react.dev), `react-dom`, [`onnxruntime-web`](https://onnxruntime.ai), [`uqr`](https://github.com/unjs/uqr), [`bun`](https://bun.com) | MIT               |
| [`@huggingface/transformers`](https://huggingface.co/docs/transformers.js)                                                                             | Apache-2.0        |
| [`wrangler`](https://developers.cloudflare.com/workers/wrangler/)                                                                                      | MIT OR Apache-2.0 |
