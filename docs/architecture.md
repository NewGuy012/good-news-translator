# Architecture & Licensing

**Good News Translator** runs speech-to-text (STT) and translation locally on the AV booth computer. **Cloudflare Workers + SQLite Durable Objects** serve the web app and relay caption text to phones, which use built-in `speechSynthesis` and run no AI models.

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

Only `/api/*` and `/ws/*` invoke the Worker and Durable Object; static assets are served directly.

## Booth AI Pipeline

Audio is captured at 16 kHz mono (32 ms frames) with an 85 Hz high-pass filter (plus a 7.2 kHz low-pass filter when downsampling). **Silero VAD** runs in a WASM worker with RMS fallback, splitting on ~0.7 s pauses (~8 s soft split, ~16 s hard cap, ~2 s interim previews). STT and translation run in separate Web Workers:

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
    Clause["Clause Buffer (<=2 chunks, 160 chars, 1.8 s)"]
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
  MtQ -- "high priority" --> MtW
  MtQ -. "local mode" .-> LocalMt
  Clause -. "buffered interim" .-> Emit
```

| Stage            | Browser WebGPU (Default)          | Local Server (Optional)              |
| ---------------- | --------------------------------- | ------------------------------------ |
| **STT**          | Whisper Turbo (~1.47 GB)          | `POST :8081/v1/audio/transcriptions` |
| **Translation**  | Qwen3-4B-Instruct-2507 (~2.89 GB) | `POST :8080/v1/chat/completions`     |
| **Interim text** | On (preemptible)                  | On (single in-flight)                |

_Uses `fp16`+`q4f16` (Whisper) and `q4f16` (`Qwen3-4B`) when `shader-f16` is available, else `q4` (~4.4 GB cached)._

- **Clause buffering:** Holds incomplete fragments (Korean SOV clauses and English trailing conjunctions/prepositions, up to 2 chunks / 160 chars / 1.8 s) until the clause finishes, or flushes on stop or direction change.
- **Queues & phone TTS:** `SerialQueue` caps pending work at 4 jobs per stage (drops oldest). Phones prefer natural system voices, chunk at ≤160 chars, cap backlog at 6 lines, and speed up `+0.15×` when 2+ lines wait (max `1.5×`).
- **Glossary & prompting:** Includes all 66 Bible books (with spoken aliases) plus 384 KO→EN / 353 EN→KO church and theological terms, layered with **This Service** notes/overrides and a saved **Church Glossary** (`.txt` import/export; precedence: `weekly > church > books > built-in`).
- **STT & MT prompts:** Whisper gets a 180-char prompt (recent tail, language-matched topic, custom terms, homophones); Cohere ignores `prompt`. Final STT utterances pass conservative church-term cleanup (`applyConservativeSttCorrections`; interim previews run `cleanTranscriptText` only). LLMs keep rules/topic/notes static in `system` for KV-cache reuse, passing the last 1 line and up to 16 matched terms in `user` (`64–384` max tokens).
- **Readiness gating, staged handoff & explicit fallback:** In both modes, starting the mic before models finish loading opens the live level meter while pausing STT/translation until ready (manual text gates only on the translator). Local Server errors never silently download Browser WebGPU weights: `503` loading/downloading and unreachable dropouts auto-pause, clear pending work, and auto-recover via 2 s polling with **Retry** and explicit **Switch to Browser** actions. Switching modes while the active backend is healthy uses make-before-break handoff, and cutting over `Browser → Local` terminates the WebGPU workers once idle to immediately reclaim ~4+ GB of GPU memory.

> [!IMPORTANT]
> **No model fine-tuning — prompt and inference tuning only.** All models run as unmodified off-the-shelf weights (ONNX or GGUF). Only pursue **prompt tuning** (instructions, context, glossary, STT biasing/cleanup) and **inference tuning** (quantization, KV-cache reuse, `--swa-full`, decoding/token budgets, VAD/clause buffering, or stronger off-the-shelf models) — never LoRA adapters, fine-tuning, or custom model hosting.

### VAD Chunking State Machine

Frames (32 ms) count as voiced when Silero probability is `>= 0.50` to start / `>= 0.35` to continue (RMS `>= 0.012` fallback):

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

Emitted clips must be `>= 0.45 s` with `>= 6` voiced frames and `>= 20%` voiced ratio (keeping a `160 ms` tail).

### Local Server Helper (`bun run local-ai`)

Starts local STT (`:8081`, `q8_0` KV + `--cache-ram 0` for Cohere, or `whisper-server` + Silero VAD) and LLM (`:8080`, `q8_0` KV, `--cache-reuse 256`, `--cache-ram 256`, `-c 2048`, `-fa on`, `--no-webui`, `-ngl all`, plus `--swa-full` for Gemma 4) in parallel behind a loopback CORS + Private Network Access proxy (`CORS_ORIGINS`):

```mermaid
flowchart LR
  Browser["Booth Browser (HTTPS or localhost:8787)"]

  subgraph Helper["bun run local-ai (127.0.0.1)"]
    ProxyStt["CORS + PNA Proxy (:8081, Max-Age 600s)"]
    ProxyLlm["CORS + PNA Proxy (:8080, Max-Age 600s)"]
    SttSrv["STT Server (llama-server q8_0 KV or whisper-server + Silero VAD)"]
    LlmSrv["LLM Server (llama-server, -c 2048, q8_0 KV, --cache-ram 256)"]
    ProxyStt -- "ephemeral port" --> SttSrv
    ProxyLlm -- "ephemeral port" --> LlmSrv
  end

  Browser -- "POST /v1/audio/transcriptions" --> ProxyStt
  Browser -- "POST /v1/chat/completions" --> ProxyLlm
```

Proxies validate `Origin` against `CORS_ORIGINS`, cache `OPTIONS` preflights (`Access-Control-Max-Age: 600`) with `Access-Control-Allow-Private-Network: true`, and return per-server `503` loading/downloading status until `/health` passes. Startup errors fail fast with the child's log tail; mid-service crashes auto-restart only the crashed server (up to 3 times in 60 s with backoff), and shutdown escalates to `SIGKILL` after 3 s.

| Env Var                                  | Values / Presets                                                                                                  | Default                           |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| `STT_PRESET`                             | `cohere-transcribe-2.0`, `cohere-transcribe-2.0-nano`, `whisper-large-v3-turbo` (+VAD), `whisper-large-v3` (+VAD) | `cohere-transcribe-2.0`           |
| `LLM_PRESET`                             | `gemma4-26b-a4b` (`UD-IQ4_XS`, 24 GB+ Macs), `qwen3-4b` (`Q4_K_M`, 8–16 GB)                                       | `gemma4-26b-a4b`                  |
| `OFFLINE`                                | `1` / `true` — passes `--offline` to `llama-server` and disables Whisper downloads                                | off                               |
| `LLM_MODEL` / `STT_MODEL`                | Local `.gguf` (or Whisper `.bin`) file path passed via `-m`                                                       | unset (`-hf` preset)              |
| `LLM_REPO` / `STT_REPO`                  | Override Hugging Face `-hf` repo/quant (e.g. `unsloth/gemma-4-26B-A4B-it-GGUF:Q8_0`)                              | preset repo                       |
| `LLM_CTX_SIZE` / `LLM_KV_TYPE`           | Context tokens (`512–131072`) / KV cache type (`f16`, `q8_0`, `q4_0`)                                             | `2048` / `q8_0`                   |
| `LLM_PORT` / `STT_PORT` / `CORS_ORIGINS` | Proxy bind ports and comma-separated allowed browser origins                                                      | `8080` / `8081` / app + localhost |
| `LOCAL_AI_VERBOSE`                       | `1` / `true` — stream full `[LLM]` / `[STT]` prefixed child logs                                                  | off (clean summary)               |

Custom `translategemma` model names also work with TranslateGemma prompting. Compare off-the-shelf models, prompts, and inference settings with `bun run eval-stt` and `bun run eval-translation`.

## Live Room & Relay

Each room ID (e.g. `sunday`) maps to one `TranslationRoom` SQLite Durable Object:

- **Auth:** Passcodes hash with SHA-256 (`gnt-v1:<roomId>:<passcode>`), sent via `Sec-WebSocket-Protocol` (`auth.<hash>`) or `x-host-token`. Blank booth passcodes generate a random UUID stored locally for seamless rejoin. Optional `HOST_PASSCODE` secret restricts hosting; >10 auth failures/min per room return `429` with `Retry-After`.
- **Keepalive & reconnect:** Clients ping every 25 s; the DO auto-replies `pong` while hibernated. `RoomClient` enforces an 8 s timeout (4 s on wake), backs off up to 10 s, verifies host credentials via `GET /api/rooms/:roomId` (`x-host-token`) after failed reconnects so expired/reclaimed hosts exit cleanly, and reconnects on visibility/online/bfcache (`pageshow`) changes.
- **Storage:** Deduplicated by `id`, capped at **200** segments (and `768 KB` per WS `snapshot`), deleted by alarm after **2 hours** idle with no host. Binary WS frames are rejected.

```mermaid
sequenceDiagram
  actor Host as Booth Host
  participant W as Worker
  participant DO as TranslationRoom DO
  actor Phone as Listener Phone

  Note over Host,DO: 1. Room Claim & WebSocket Auth
  Host->>W: POST /api/rooms (roomId?, passcode, createOnly?)
  W->>DO: POST /claim (SHA-256 tokenHash, createOnly?)
  DO-->>W: 200 ok (or 409 already_hosted / 403 mismatch / 429 rate-limited)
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

| Surface           | Route / Endpoint            | Purpose                                                      |
| ----------------- | --------------------------- | ------------------------------------------------------------ |
| Listen (Home)     | `/`                         | Preset service cards and manual Room ID join                 |
| Listener view     | `/r/:roomId`                | Live captions, wake lock, display/audio dock, QR, export     |
| Broadcast console | `/host`, `/host/:roomId`    | Nav rail, sidebar, studio controls, manual text, QR share    |
| Health / Rooms    | `/api/health`, `/api/rooms` | Health check (`GET`) and room claim (`POST`)                 |
| Room management   | `/api/rooms/:roomId`        | Room status (`GET`) and host-authenticated delete (`DELETE`) |
| Live relay        | `WS /ws/:roomId`            | Hibernating WebSocket (`?role=host` for booth)               |

- **Limits:** `16 KB` WS frame · `768 KB` WS snapshot · `2,000` chars text/glossary (`128 KB` `.txt` import) · `600` chars notes · `200` chars topic · `2–32` chars room ID · `64` chars segment ID · `4 KB` claim body · `128` chars passcode · `200` segments · `2 h` idle TTL.
- **Caching & headers:** `HostView` is code-split from listener phones. Assets use content hashes and a versioned `sw.js` (`gnt-shell-<hash>`). `public/_headers` sets `COOP: same-origin`, `COEP: credentialless`, `X-Frame-Options: DENY`, and `Content-Security-Policy` (`frame-ancestors 'none'; object-src 'none'; base-uri 'self'`); `/api/*` adds `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, and `Referrer-Policy: no-referrer`.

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

| Path                     | Responsibility                                                                                      |
| ------------------------ | --------------------------------------------------------------------------------------------------- |
| `src/client/`            | App entry (`main.tsx`, `App.tsx`), stylesheet (`styles.css`), and PWA service worker (`sw.ts`)      |
| `src/client/components/` | React 19 UI (`HostView`, `ListenerView`, `ListenerDock`, `ModalDialog`, `QrCode`, `TranscriptFeed`) |
| `src/client/lib/`        | Worker RPC, audio/VAD, pipeline, WS client, TTS, wake lock, storage, i18n                           |
| `src/client/workers/`    | `stt`, `translate`, `vad` (Silero), `pcm-worklet`, `worker-utils`                                   |
| `src/worker/`            | Cloudflare Worker router (`index.ts`) and `TranslationRoom` DO                                      |
| `src/shared/`            | Protocol, WAV codec, VAD/glossary/prompts (`ai.ts`), room state                                     |
| `scripts/`               | `build.ts`, `dev.ts`, `local-ai.ts`, STT & translation evals                                        |
| `test/`                  | `bun test` suites (6 files)                                                                         |
| `public/`                | Icons, `manifest.webmanifest`, `_headers`                                                           |

## Licensing & Attributions

© 2026 **Good News Translator**. Original code is all rights reserved unless a `LICENSE` file is added. Third-party licenses:

| Model (Booth Host Only)                                                                                                                                                   | Creator / Port                         | License          |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- | ---------------- |
| [`whisper-large-v3-turbo`](https://huggingface.co/onnx-community/whisper-large-v3-turbo) / `whisper-large-v3` _(Local)_                                                   | OpenAI / `onnx-community` / `ggml`     | MIT / Apache-2.0 |
| [`Cohere Transcribe 2.0 / Nano (GGUF)`](https://huggingface.co/ggml-org/cohere-transcribe-2.0-GGUF) _(Local)_                                                             | Cohere Labs / `ggml-org`               | Apache-2.0       |
| [`Qwen3-4B-Instruct-2507-ONNX`](https://huggingface.co/onnx-community/Qwen3-4B-Instruct-2507-ONNX) / [`GGUF`](https://huggingface.co/unsloth/Qwen3-4B-Instruct-2507-GGUF) | Alibaba / `onnx-community` / `unsloth` | Apache-2.0       |
| [`Gemma 4 26B-A4B (GGUF)`](https://huggingface.co/unsloth/gemma-4-26B-A4B-it-GGUF) _(Local)_                                                                              | Google / `unsloth`                     | Apache-2.0       |
| [`silero-vad`](https://huggingface.co/onnx-community/silero-vad)                                                                                                          | Silero Team / `onnx-community`         | MIT              |

| Open-Source Software                                                                                                                                   | License           |
| ------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------- |
| [`react`](https://react.dev), `react-dom`, [`onnxruntime-web`](https://onnxruntime.ai), [`uqr`](https://github.com/unjs/uqr), [`bun`](https://bun.com) | MIT               |
| [`@huggingface/transformers`](https://huggingface.co/docs/transformers.js)                                                                             | Apache-2.0        |
| [`wrangler`](https://developers.cloudflare.com/workers/wrangler/)                                                                                      | MIT OR Apache-2.0 |

> Phone `speechSynthesis` voices follow browser and OS terms.
