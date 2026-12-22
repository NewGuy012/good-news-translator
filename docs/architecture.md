# Architecture & Licensing

**Good News Translator** runs speech recognition, translation, and **Supertonic 3** voice synthesis locally on the AV booth computer (Browser WebGPU by default, or optional OpenAI-compatible local servers). **Cloudflare Workers + SQLite Durable Objects** serve the app and relay live captions and audio clips to congregant phones, which run no AI models.

> For setup and usage instructions, see [README.md](../README.md).

## System Overview

```mermaid
flowchart LR
  subgraph Booth["AV Booth Computer"]
    Mic["Mic / Soundboard (85 Hz HPF)"]
    VAD["Silero VAD + Chunker"]
    STT["STT (Whisper)"]
    MT["Translate (Chrome / LLM)"]
    TTS["TTS (Supertonic 3)"]
    Mic --> VAD --> STT --> MT --> TTS
  end

  Local["Optional Local Server (:8080 / :8081 / :8082)"]

  subgraph Edge["Cloudflare Edge"]
    Assets["Static PWA & Workers"]
    Worker["Worker (/api/*, /ws/*)"]
    DO["TranslationRoom (SQLite DO)"]
    Worker --> DO
  end

  subgraph Phones["Congregant Phones (No AI)"]
    UI["Live Captions & Export"]
    Audio["Audio Player + Device Voice"]
  end

  STT -. "optional" .-> Local
  MT -. "optional" .-> Local
  TTS -. "optional" .-> Local
  MT -- "1. Caption JSON" --> Worker
  TTS -- "2. Audio GNTA (async)" --> Worker
  DO -- "Text to all listeners" --> UI
  DO -- "Audio if subscribed" --> Audio
  Assets -. "Static files" .-> Booth
  Assets -. "Static files" .-> Phones
```

Static requests bypass the Worker (`run_worker_first: ["/api/*", "/ws/*"]`), so only API calls and WebSockets invoke the Worker and Durable Object.

## Booth AI Pipeline

Speech capture applies an 85 Hz high-pass filter (plus a 7.2 kHz anti-aliasing low-pass filter when resampling from >16 kHz) to 16 kHz mono 32 ms frames. **Silero VAD** (WASM, with RMS fallback until loaded) segments speech using a ~0.9 s pause tolerance, ~8 s soft split, ~16 s hard cap (~0.45 s overlap), and ~2 s interim previews.

Dedicated Web Workers run STT, translation, and TTS concurrently:

| Stage            | Light (Chrome)               | Moderate — Default             | Heavy                    | Intensive                         | Local Server (Optional)                                   |
| ---------------- | ---------------------------- | ------------------------------ | ------------------------ | --------------------------------- | --------------------------------------------------------- |
| **STT**          | Whisper Turbo (~1.5 GB)      | Whisper Turbo (~1.5 GB)        | Whisper Turbo (~1.5 GB)  | Whisper Large-v3 (~1.9 GB)        | `POST :8081/v1/audio/transcriptions`                      |
| **Translation**  | Chrome Translator API (0 MB) | LFM2.5-1.2B-Instruct (~760 MB) | HY-MT1.5-1.8B (~1.23 GB) | Qwen3-4B-Instruct-2507 (~2.89 GB) | `POST :8080/v1/chat/completions`                          |
| **Voice (TTS)**  | Supertonic 3 (~398 MB)       | Supertonic 3 (~398 MB)         | Supertonic 3 (~398 MB)   | Supertonic 3 (~398 MB)            | Optional `POST :8082/v1/audio/speech` (else Supertonic 3) |
| **Interim text** | On (preemptible)             | On (preemptible)               | On (preemptible)         | Off                               | On (single in-flight)                                     |

_WebGPU precision:_ Whisper uses `fp16` encoder + `q4f16` decoder when `shader-f16` is available (else `q4`); LLMs use `q4f16` (else `q4`). Supertonic 3 tries WebGPU and falls back to WASM.

- **Captions before audio:** Translations publish immediately with a `segmentId`, then queue speech synthesis asynchronously (`SerialQueue` caps: 4 STT, 4 translate, 2 TTS; drops oldest when behind).
- **Compact audio (`GNTA`):** Supertonic 3 (10 voices `M1–M5`/`F1–F5`, default **M2**) downsamples 44.1 kHz PCM to 22.05 kHz and encodes 4-bit IMA-ADPCM (~11 KB/s, ~55 KB per 5 s sentence). Phones decode to a WAV `Blob` in `<audio>` with pitch preservation, silent-WAV unlock for iOS, Media Session controls, a 3-clip backlog cap, and `+0.15×` catch-up boost when 2+ clips are queued (max `1.5×`). Local Server TTS wraps `mp3` or `mp4` in the same `GNTA` envelope.
- **Sermon context & glossary:** All **66 Bible books** (KO ↔ EN) and **65 church terms** are built in, plus custom terms and overrides.
  - **Whisper STT** gets a 400-char prompt: sermon topic → topic-matched Bible books → custom terms → built-in terms + recent source tail (160 chars).
  - **Qwen3-4B** keeps rules and sermon topic static in the `system` message for KV-cache reuse, passing matched current-line terms (up to 16, longest-first with whole-word English matching) and up to **8 recent bilingual segments** in the `user` turn.
  - **LFM2.5-1.2B** and **HY-MT1.5-1.8B** stay stateless with up to 16 matched current-line terms to avoid drift.
  - **TranslateGemma 3 4B** (local option) uses a single prompt with topic, matched terms, and up to **4 recent segments** (auto-switching to structured `source_lang_code`/`target_lang_code` messages if an external `llama-server --jinja` template requires it).
- **Automatic fallback:** If Chrome Translator is unavailable or fails, Light falls back to **LFM2.5-1.2B**. If any Local Server endpoint fails mid-service, that stage falls back to Browser WebGPU / Supertonic 3 with a **Retry** banner.
- **Local Server helper:** `bun run local-ai` launches `whisper-server` (`ggml-large-v3-turbo-q5_0.bin`) on `:8081` and `llama-server` on `:8080` (`Qwen3-4B-Instruct-2507-GGUF` by default, or `LLM_PRESET=translategemma-4b` for **TranslateGemma 3 4B**).

## Live Room & Relay

Each room ID (e.g. `sunday`) maps to one `TranslationRoom` SQLite Durable Object.

- **Auth:** Passcodes are SHA-256 hashed (`gnt-v1:<roomId>:<passcode>`). WebSockets send the hash in `Sec-WebSocket-Protocol` (`gnt-v1`, `auth.<hash>`); HTTP calls use `x-host-token`. Deployers may also set an optional `HOST_PASSCODE` Worker secret.
- **Hibernation & reconnect:** Clients ping every 25 s; the DO auto-replies `pong` at the edge without waking from hibernation. `RoomClient` enforces an 8 s pong timeout (4 s on tab wake), uses exponential backoff up to 10 s, stops only on `4000–4999` auth/deletion closes (or host health-probe confirmation), and wakes immediately on `visibilitychange` / `online`.
- **Opt-in audio relay:** Listener sockets track `audioSub` per connection (`{ type: "audio_sub", enabled }`, re-sent on reconnect). Validated host `GNTA` frames are never stored and only forwarded to subscribed listeners.
- **Persistence & cleanup:** Text segments are deduplicated by `id`, capped at **200** per room, and automatically cleared by a DO alarm after **2 hours** of inactivity with no host connected.

## Routes, Limits & Caching

| Surface           | Route / Endpoint            | Purpose                                                             |
| ----------------- | --------------------------- | ------------------------------------------------------------------- |
| Listen (Home)     | `/`                         | Preset service cards and collapsible manual Room ID join            |
| Listener view     | `/r/:roomId`                | No-AI captions, wake lock, export, Natural or Device Voice playback |
| Broadcast console | `/host`, `/host/:roomId`    | Collapsible icon rail, rooms sidebar, live studio, text input, QR   |
| Health check      | `GET /api/health`           | Returns `{ ok: true }`                                              |
| Claim room        | `POST /api/rooms`           | Validates room/passcode and returns `tokenHash`                     |
| Room status       | `GET /api/rooms/:roomId`    | Returns hosted/live/listener/segment/timestamp status               |
| Delete room       | `DELETE /api/rooms/:roomId` | Host-authenticated deletion (closes host sockets, clears storage)   |
| Live relay        | `WS /ws/:roomId`            | Hibernating WebSocket (`?role=host` for booth)                      |

- **Limits:** `16 KB` text WS frame, `512 KB` binary `GNTA` frame, `2,000` chars text/glossary, `200` chars topic, `64` chars ID, `4 KB` claim body, `128` chars passcode, `200` segments, `2 h` idle TTL.
- **Caching & security headers:** `bun run build` code-splits `HostView` out of the listener bundle, outputs content-hashed workers/chunks, and versions `sw.js` as `gnt-shell-<hash>` (precaching `/`, `manifest.webmanifest`, and `icon.svg`). `public/_headers` sets `COOP: same-origin`, `COEP: credentialless`, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, `no-cache` on `/sw.js` and `/index.html`, and immutable 1-year caching on hashed assets. Note: full browser reloads route back to `/`.

## Project Structure

| Path                  | Responsibility                                                                                |
| --------------------- | --------------------------------------------------------------------------------------------- |
| `src/client/`         | React 19 UI (`App`, `HostView`, `ListenerView`, `QrCode`, `TranscriptFeed`, `sw.ts`)          |
| `src/client/lib/`     | Worker RPC, audio/VAD capture, Chrome Translator, pipeline, WS client, TTS, wake lock, i18n   |
| `src/client/workers/` | `stt`, `translate`, `tts` (Supertonic 3), `vad` (Silero), `pcm-worklet`, `worker-utils`       |
| `src/worker/`         | Cloudflare Worker router (`index.ts`) and `TranslationRoom` DO (`room.ts`)                    |
| `src/shared/`         | Protocol, `audio-codec` (WAV/IMA-ADPCM/`GNTA`), `ai` (VAD/glossary/prompts), `room-state`     |
| `scripts/`            | Bun build (`build.ts`), local dev watcher (`dev.ts`), local AI launcher (`local-ai.ts`)       |
| `test/`               | `bun test` suites (protocol, codec, glossary, pipeline, mobile client, room state, Worker/DO) |
| `public/`             | Icons, `manifest.webmanifest`, and `_headers`                                                 |

## Licensing & Attributions

© 2026 **Good News Translator**. Original project code is all rights reserved unless a `LICENSE` file is added. Third-party models and libraries carry their own licenses:

### AI Models (Booth Host Only)

| Model                                                                                                                                                                             | Creator / Port                         | License                               |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- | ------------------------------------- |
| [`whisper-large-v3-turbo`](https://huggingface.co/onnx-community/whisper-large-v3-turbo) / [`whisper-large-v3-ONNX`](https://huggingface.co/onnx-community/whisper-large-v3-ONNX) | OpenAI / `onnx-community`              | MIT / Apache-2.0                      |
| [Chrome Translator API](https://developer.chrome.com/docs/ai/translator-api)                                                                                                      | Google                                 | Chrome Built-in AI                    |
| [`LFM2.5-1.2B-Instruct-ONNX`](https://huggingface.co/LiquidAI/LFM2.5-1.2B-Instruct-ONNX)                                                                                          | Liquid AI                              | **LFM Open License v1.0**             |
| [`HY-MT1.5-1.8B-ONNX`](https://huggingface.co/onnx-community/HY-MT1.5-1.8B-ONNX)                                                                                                  | Tencent / `onnx-community`             | **Tencent Hunyuan Community License** |
| [`Qwen3-4B-Instruct-2507-ONNX`](https://huggingface.co/onnx-community/Qwen3-4B-Instruct-2507-ONNX) / [`GGUF`](https://huggingface.co/unsloth/Qwen3-4B-Instruct-2507-GGUF)         | Alibaba / `onnx-community` / `unsloth` | Apache-2.0                            |
| [`TranslateGemma 3 4B (GGUF)`](https://huggingface.co/mradermacher/translategemma-4b-it-GGUF) _(Local Server option)_                                                             | Google / `mradermacher`                | **Gemma Terms of Use**                |
| [`silero-vad`](https://huggingface.co/onnx-community/silero-vad)                                                                                                                  | Silero Team / `onnx-community`         | MIT                                   |
| [`supertonic-3`](https://huggingface.co/Supertone/supertonic-3)                                                                                                                   | Supertone                              | **OpenRAIL-M**                        |

> Phone **Device Voice** (`speechSynthesis`) follows browser/OS terms. `LFM2.5-1.2B-Instruct` uses LFM Open License v1.0 (free for non-profits and organizations under \$10M annual revenue). `HY-MT1.5-1.8B` uses the Tencent Hunyuan Community License, `TranslateGemma 3 4B` uses the Gemma Terms of Use, and `supertonic-3` uses OpenRAIL-M responsible-use terms.

### Open-Source Software

| Software                                                                                                                                               | License           |
| ------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------- |
| [`react`](https://react.dev), `react-dom`, [`onnxruntime-web`](https://onnxruntime.ai), [`uqr`](https://github.com/unjs/uqr), [`bun`](https://bun.com) | MIT               |
| [`@huggingface/transformers`](https://huggingface.co/docs/transformers.js)                                                                             | Apache-2.0        |
| [`wrangler`](https://developers.cloudflare.com/workers/wrangler/)                                                                                      | MIT OR Apache-2.0 |
