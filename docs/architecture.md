# Architecture & Licensing

**Good News Translator** runs speech recognition and translation locally on the AV booth computer (Browser WebGPU by default, or optional OpenAI-compatible local servers). **Cloudflare Workers + SQLite Durable Objects** serve the app and relay live captions to congregant phones, which read translations aloud using their built-in `speechSynthesis` voice and run no AI models.

> See also: [README](../README.md) · [Benchmarks](./benchmark.md) · [Roadmap](./roadmap.md)

## System Overview

```mermaid
flowchart LR
  subgraph Booth["AV Booth Computer"]
    Mic["Mic / Soundboard (85 Hz HPF)"]
    VAD["Silero VAD + Chunker"]
    STT["STT (Whisper Turbo)"]
    MT["Translate (Qwen3-4B / LLM)"]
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

```mermaid
flowchart TD
  subgraph Capture["Audio Thread & Main Thread"]
    Mic["getUserMedia (mono, EC/NS off)"]
    HPF["85 Hz High-Pass Filter"]
    LPF["7.2 kHz Low-Pass (if >16 kHz)"]
    Worklet["pcm-worklet.ts (16 kHz, 32 ms frames + RMS)"]
    Chunker["VadChunker (RMS fallback if busy/loading)"]
    Mic --> HPF --> LPF --> Worklet --> Chunker
  end

  subgraph Workers["Dedicated Web Workers"]
    VadW["vad.worker.ts (Silero VAD v5 WASM)"]
    SttW["stt.worker.ts (Whisper Turbo WebGPU)"]
    MtW["translate.worker.ts (Qwen3-4B WebGPU)"]
  end

  subgraph Pipeline["HostSpeechPipeline (Main Thread)"]
    SttQ["STT SerialQueue (cap 4)"]
    Clean["Clean, Corrections & Overlap Trim"]
    Clause["KO Clause Buffer (<=2 chunks, 160 chars, 1.8 s)"]
    MtQ["Translate SerialQueue (cap 4)"]
    Manual["Manual Text Input"]
    Emit["Publish Caption / Interim"]
    SttQ --> Clean --> Clause --> MtQ --> Emit
    Manual --> MtQ
  end

  subgraph LocalOpt["Optional Local Server"]
    LocalStt["POST :8081/v1/audio/transcriptions"]
    LocalMt["POST :8080/v1/chat/completions"]
  end

  Chunker -- "512-sample frame (<16 queued)" --> VadW
  VadW -- "speech prob" --> Chunker
  Chunker -- "utterance" --> SttQ
  Chunker -- "interim (~2 s)" --> SttW
  Chunker -. "interim (single in-flight)" .-> LocalStt
  SttQ -- "high priority (preempts interim)" --> SttW
  SttQ -. "local mode" .-> LocalStt
  LocalStt -. "on error -> fallback" .-> SttW
  MtQ -- "high priority" --> MtW
  MtQ -. "local mode" .-> LocalMt
  LocalMt -. "on error -> fallback" .-> MtW
  Clause -. "buffered interim" .-> Emit
```

| Stage            | Browser WebGPU (Default)          | Local Server (Optional)              |
| ---------------- | --------------------------------- | ------------------------------------ |
| **STT**          | Whisper Turbo (~1.47 GB)          | `POST :8081/v1/audio/transcriptions` |
| **Translation**  | Qwen3-4B-Instruct-2507 (~2.89 GB) | `POST :8080/v1/chat/completions`     |
| **Interim text** | On (preemptible)                  | On (single in-flight)                |

_WebGPU precision:_ Whisper uses `fp16` encoder + `q4f16` decoder when `shader-f16` is available (else `q4`); `Qwen3-4B` uses `q4f16` (else `q4`). (~4.19 GB cached in browser storage after download.)

- **Korean SOV clause buffering:** Incomplete Korean fragments ending on particles, connectives, or modifiers are held briefly (up to `2` chunks / `160` chars, `1.8 s` timer) in the `Listening…` interim slot until the verb arrives, or flushed on mic stop / direction switch.
- **Queuing & playback:** `SerialQueue` caps pending work at 4 STT and 4 translate jobs (dropping oldest when behind). Phones use native `speechSynthesis` (preferring Enhanced/Premium/Neural/Natural/Siri/Google voices) with ≤160-char chunking, retained utterance refs, 60 ms cancel settle delay, 5 s `resume()` checks, a 6-line backlog cap, and `+0.15×` catch-up boost at 2+ queued (max `1.5×`).
- **Sermon context & glossary:** Includes all **66 Bible books** (KO ↔ EN plus spoken aliases and ambiguous English book guards) and **384 KO→EN / 353 EN→KO KRV/NKRV ↔ NIV/ESV church, liturgical, theological, and biblical terms** (bidirectional Korean compound spacing tolerance, KO→EN-only archaic/idiom entries, plural/possessive English matching), plus **This Service** (topic, optional 600-char notes, weekly overrides with 1-click clear) and searchable permanent **Church Glossary** (`.txt` import/export ignoring `#` comments; precedence: `weekly > church > books > built-in`).
  - **STT prompting & cleanup:** Whisper receives a 180-char punctuated prompt (fits inside WebGPU's 160-token and `whisper.cpp`'s 224-token caps): ~56-char recent tail, language-matched topic (Hangul topic prose skipped in `en` mode), weekly & church custom terms, topic/notes-matched Bible books, and biblical homophones. Cohere Transcribe 2.0 ignores `prompt`. All backends pass through `cleanTranscriptText` and topic/notes/glossary-gated `applyConservativeSttCorrections` (unambiguous church/book typos, strictly gated `보열`/`회계`/`교재`/`현금`/`구언`/`은애`, and gated rare biblical names).
  - **Translation prompts:** Context-aware LLMs (`Gemma 4 26B-A4B`, `Qwen3-4B`) keep rules, background sermon topic, and optional non-empty sermon notes static in `system` for KV-cache reuse, passing the **1 most recent bilingual segment** plus up to 16 matched current-line terms (longest-first) in `user`. Output length is bounded dynamically (`computeMaxTranslationTokens`, 64–384 tokens).
- **Automatic fallback:** If a Local Server endpoint fails mid-service, that stage falls back to Browser WebGPU with a **Retry** banner.

> [!IMPORTANT]
> **No model fine-tuning — prompt and inference tuning only.** All models run as unmodified off-the-shelf weights (ONNX or GGUF). Quality and latency improvements should only be pursued through **prompt tuning** (system instructions, sermon topic/notes, glossary matching, recent-line context, STT biasing, and conservative post-corrections) and **inference tuning** (quantization, KV-cache precision and prefix reuse, `--swa-full`, decoding/token budgets, VAD/clause buffering, or adopting stronger off-the-shelf models) — never LoRA adapters, weight fine-tuning, or custom model hosting.

### VAD Chunking State Machine

`VadChunker` classifies each 32 ms frame using Silero speech probability (`>= 0.50` start, `>= 0.35` continue) or RMS (`>= 0.012`) as fallback until Silero loads or if 16 frames are already queued:

```mermaid
stateDiagram-v2
  [*] --> Idle
  Idle --> Idle: Unvoiced frame (keep 384 ms pre-roll)
  Idle --> Speaking: Voiced frame (attach pre-roll)
  Speaking --> Speaking: Voiced frame (reset silence counter)
  Speaking --> Speaking: Every ~2 s (emit interim audio)
  Speaking --> Speaking: Length >= 16 s (split at min RMS in last 1.5 s, keep 448 ms overlap)
  Speaking --> Idle: Silence >= 700 ms (hang expired)
  Speaking --> Idle: Length >= 8 s and silence >= 350 ms (soft split)
  Speaking --> Idle: Stop Mic with flush (emit if valid)
```

Utterances are emitted only when at least `0.45 s` long with `>= 6` voiced frames and `>= 20%` voiced ratio, trimmed to keep a `160 ms` natural tail. On hang or soft splits, trailing unvoiced frames seed the next `pre-roll` buffer.

### Local Server Helper (`bun run local-ai`)

Starts local STT (`:8081`) and translation LLM (`:8080`, `q8_0` KV cache, `--cache-reuse 256`, `-c 4096`, `-fa on`, plus `--swa-full` for Gemma 4) behind a loopback CORS / Private Network Access proxy (`CORS_ORIGINS`):

```mermaid
flowchart LR
  Browser["Booth Browser (HTTPS or localhost:8787)"]

  subgraph Helper["bun run local-ai (127.0.0.1)"]
    ProxyStt["CORS + PNA Proxy (:8081)"]
    ProxyLlm["CORS + PNA Proxy (:8080)"]
    SttSrv["STT Server (llama-server or whisper-server + Silero VAD)"]
    LlmSrv["LLM Server (llama-server, -c 4096, q8_0 KV)"]
    ProxyStt -- "ephemeral port" --> SttSrv
    ProxyLlm -- "ephemeral port" --> LlmSrv
  end

  Browser -- "POST /v1/audio/transcriptions" --> ProxyStt
  Browser -- "POST /v1/chat/completions" --> ProxyLlm
```

Each proxy validates `Origin` against `CORS_ORIGINS` (or rejects cross-site requests without `Origin`), answers `OPTIONS` with `Access-Control-Allow-Private-Network: true`, strips `Host`/`Origin`/`Accept-Encoding`/`Sec-Fetch-*` before forwarding, and returns `503` JSON while the upstream server is still loading.

| Env Var      | Presets                                                                                                                                                                    | Default                 |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| `STT_PRESET` | `cohere-transcribe-2.0` (`llama-server`, `--temp 0`), `cohere-transcribe-2.0-nano`, `whisper-large-v3-turbo` (`q8_0` + Silero VAD v6.2), `whisper-large-v3` (`q5_0` + VAD) | `cohere-transcribe-2.0` |
| `LLM_PRESET` | `gemma4-26b-a4b` (`UD-IQ4_XS`, best for 24 GB Macs), `qwen3-4b` (`Q4_K_M`, fastest for 8–16 GB)                                                                            | `gemma4-26b-a4b`        |

Custom `translategemma` model names entered in `Local LLM model` still support TranslateGemma prompting and strict-Jinja fallback. Use `bun run eval-stt` and `bun run eval-translation` to compare off-the-shelf models, prompts, and inference settings side by side.

## Live Room & Relay

Each room ID (e.g. `sunday`) maps to one `TranslationRoom` SQLite Durable Object.

- **Auth:** Passcodes are SHA-256 hashed (`gnt-v1:<roomId>:<passcode>`). WebSockets pass the hash via `Sec-WebSocket-Protocol` (`gnt-v1`, `auth.<hash>`); HTTP calls use `x-host-token`. Deployers may set an optional `HOST_PASSCODE` Worker secret.
- **Hibernation & reconnect:** Clients ping every 25 s; the DO auto-replies `pong` at the edge without waking from hibernation. `RoomClient` enforces an 8 s pong timeout (4 s on wake), backs off up to 10 s, stops only on `4000–4999` auth/deletion closes (or host health-probe confirmation), and wakes immediately on `visibilitychange` / `online`.
- **Persistence & cleanup:** Segments are deduplicated by `id`, capped at **200** per room, and cleared by a DO alarm after **2 hours** of inactivity with no host connected. Binary WebSocket frames are rejected.

### Room Auth, Live Relay & Hibernation

```mermaid
sequenceDiagram
  actor Host as Booth Host
  participant W as Worker
  participant DO as TranslationRoom DO
  actor Phone as Listener Phone

  Note over Host,DO: 1. Room Claim & WebSocket Auth
  Host->>W: POST /api/rooms (roomId?, passcode)
  W->>DO: POST /claim (SHA-256 tokenHash)
  DO-->>W: 200 ok (or 403 passcode mismatch)
  W-->>Host: ok, roomId, tokenHash
  Host->>W: WS /ws/:roomId?role=host (Sec-WebSocket-Protocol gnt-v1, auth.hash)
  W->>DO: Forward upgrade + x-room-id
  DO-->>Host: 101 + snapshot (live, listenerCount, segments)
  Phone->>W: WS /ws/:roomId (gnt-v1)
  W->>DO: Forward upgrade + x-room-id
  DO-->>Phone: 101 + snapshot
  DO-->>Host: presence (listenerCount, excludes joiner)

  Note over Host,Phone: 2. Live Caption Relay
  Host->>DO: interim (draft source/translation)
  DO-->>Phone: interim (not persisted, excludes sender)
  Host->>DO: publish (id, srcLang, tgtLang, sourceText, translatedText)
  Note over DO: Dedup by id, insert SQLite, prune seq <= seg.seq - 200
  DO-->>Phone: segment (+ status live if newly live)
  DO-->>Host: segment (+ status live if newly live)

  Note over Host,Phone: 3. Hibernation Keepalive (every 25 s)
  Phone->>DO: ping
  DO-->>Phone: pong (edge auto-response, stays hibernated)
  Host->>DO: ping
  DO-->>Host: pong (edge auto-response, stays hibernated)

  Note over Host,Phone: 4. End or Cleanup
  alt Host ends broadcast
    Host->>DO: end
    DO-->>Host: status (live=false)
    DO-->>Phone: status (live=false)
    Note over DO: Schedule 2 h alarm
  else DELETE /api/rooms/:roomId or 2 h alarm (0 hosts)
    DO-->>Host: close 4001 (if deleted)
    Note over DO: Delete meta and segments
    DO-->>Phone: status (live=false, if live) + cleared
  end
```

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

- **Limits:** `16 KB` text WS frame, `2,000` chars text/glossary, `600` chars sermon notes, `200` chars topic, `64` chars ID, `4 KB` claim body, `128` chars passcode, `200` segments, `2 h` idle TTL.
- **Caching & headers:** `bun run build` code-splits `HostView` out of the listener bundle, outputs content-hashed workers/chunks, and versions `sw.js` as `gnt-shell-<hash>` (precaching `/`, `manifest.webmanifest`, and `icon.svg`). `public/_headers` sets `COOP: same-origin`, `COEP: credentialless`, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, `no-cache` on `/sw.js` and `/index.html`, and immutable 1-year caching on hashed assets.

### Service Worker Caching Strategy

```mermaid
flowchart LR
  Req["Fetch Request"]
  Bypass["Bypass SW -> Network"]
  Nav["Network-first (fallback cached /)"]
  Hashed["Cache-first (gnt-shell-hash)"]
  Unhashed["Network-first (cache fallback)"]
  Static["Stale-while-revalidate"]

  Req -- "non-GET, cross-origin, /sw.js, /api/*, /ws/*" --> Bypass
  Req -- "mode: navigate" --> Nav
  Req -- "hashed JS/CSS & workers" --> Hashed
  Req -- "unhashed JS/CSS (dev)" --> Unhashed
  Req -- "icons, manifest, other" --> Static
```

## Project Structure

| Path                  | Responsibility                                                                                                               |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `src/client/`         | React 19 UI (`App`, `HostView`, `ListenerView`, `ListenerDock`, `QrCode`, `TranscriptFeed`, `sw.ts`)                         |
| `src/client/lib/`     | Worker RPC, audio/VAD capture, pipeline, WS client, TTS, wake lock, i18n                                                     |
| `src/client/workers/` | `stt`, `translate`, `vad` (Silero), `pcm-worklet`, `worker-utils`                                                            |
| `src/worker/`         | Cloudflare Worker router (`index.ts`) and `TranslationRoom` DO (`room.ts`)                                                   |
| `src/shared/`         | Protocol, `audio-codec` (WAV), `ai` (VAD/glossary/prompts), `room-state`                                                     |
| `scripts/`            | `build.ts`, `dev.ts`, `local-ai.ts`, eval harnesses (`eval-stt*`, `eval-translation.ts`, `eval-suite.ts`, `eval-metrics.ts`) |
| `test/`               | `bun test` suites (`ai-pipeline`, `eval-metrics`, `mobile-client`, `protocol`, `room-state`, `worker`)                       |
| `public/`             | Icons, `manifest.webmanifest`, and `_headers`                                                                                |

## Licensing & Attributions

© 2026 **Good News Translator**. Original project code is all rights reserved unless a `LICENSE` file is added. Third-party models and libraries carry their own licenses:

### AI Models (Booth Host Only)

| Model                                                                                                                                                                     | Creator / Port                         | License          |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- | ---------------- |
| [`whisper-large-v3-turbo`](https://huggingface.co/onnx-community/whisper-large-v3-turbo) / `whisper-large-v3` _(Local Server)_                                            | OpenAI / `onnx-community` / `ggml`     | MIT / Apache-2.0 |
| [`Cohere Transcribe 2.0 / Nano (GGUF)`](https://huggingface.co/ggml-org/cohere-transcribe-2.0-GGUF) _(Local Server)_                                                      | Cohere Labs / `ggml-org`               | Apache-2.0       |
| [`Qwen3-4B-Instruct-2507-ONNX`](https://huggingface.co/onnx-community/Qwen3-4B-Instruct-2507-ONNX) / [`GGUF`](https://huggingface.co/unsloth/Qwen3-4B-Instruct-2507-GGUF) | Alibaba / `onnx-community` / `unsloth` | Apache-2.0       |
| [`Gemma 4 26B-A4B (GGUF)`](https://huggingface.co/unsloth/gemma-4-26B-A4B-it-GGUF) _(Local Server)_                                                                       | Google / `unsloth`                     | Apache-2.0       |
| [`silero-vad`](https://huggingface.co/onnx-community/silero-vad)                                                                                                          | Silero Team / `onnx-community`         | MIT              |

> Phone **Device Voice** (`speechSynthesis`) follows browser/OS terms.

### Open-Source Software

| Software                                                                                                                                               | License           |
| ------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------- |
| [`react`](https://react.dev), `react-dom`, [`onnxruntime-web`](https://onnxruntime.ai), [`uqr`](https://github.com/unjs/uqr), [`bun`](https://bun.com) | MIT               |
| [`@huggingface/transformers`](https://huggingface.co/docs/transformers.js)                                                                             | Apache-2.0        |
| [`wrangler`](https://developers.cloudflare.com/workers/wrangler/)                                                                                      | MIT OR Apache-2.0 |
