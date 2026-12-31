# Architecture & Licensing

**Good News Translator** runs speech-to-text (STT), translation, and optional **Supertonic 3** TTS locally on the AV booth computer. **Cloudflare Workers + SQLite Durable Objects** serve the web app and relay captions (plus optional booth audio frames) to phones, which run no AI models and fall back to built-in `speechSynthesis` when booth voice is off.

> See also: [README](../README.md) · [Benchmarks](./benchmark.md) · [Roadmap](./roadmap.md)

## System Overview

```mermaid
flowchart LR
  subgraph Booth["AV Booth Computer"]
    Mic["Mic / Soundboard (85 Hz HPF)"]
    VAD["Silero VAD + Chunker"]
    STT["STT (Cohere 2.0 Nano)"]
    MT["Translate (Qwen3-4B / LLM)"]
    Mic --> VAD --> STT --> MT
  end

  Local["Optional Local Server (:8080 / :8081 / :8082 TTS)"]

  subgraph Edge["Cloudflare Edge"]
    Assets["Static PWA & Workers"]
    Worker["Worker (/api/*, /ws/*)"]
    DO["TranslationRoom (SQLite DO)"]
    Worker --> DO
  end

  subgraph Phones["Congregant Phones (No AI)"]
    UI["Live Captions & Export"]
    Audio["Booth Audio (AAC/WAV) or speechSynthesis"]
  end

  STT -. "optional" .-> Local
  MT -. "optional" .-> Local
  MT -- "Caption JSON" --> Worker
  Local -. "optional GNTA audio" .-> Worker
  DO -- "Text + optional audio to listeners" --> UI
  UI --> Audio
  Assets -. "Static files" .-> Booth
  Assets -. "Static files" .-> Phones
```

Only `/api/*` and `/ws/*` invoke the Worker and Durable Object; static assets are served directly.

## Booth AI Pipeline

Audio is captured at 16 kHz mono (32 ms frames, stereo downmixed to mono) with an 85 Hz high-pass filter. **Silero VAD** and `VadChunker` run directly inside a WASM worker fed by `pcm-worklet.ts` over a dedicated `MessageChannel`, backed by `VadFrameQueue` (which sheds backlog ≥ 2 frames to RMS fallback and resets LSTM state once per busy burst). Browser mode splits on ~0.7 s pauses (~8 s soft split / ~0.35 s breath, ~16 s hard cap, ~2 s interim previews); **Local Server** uses tighter pacing (~0.55 s pause, ~5.5 s soft split / ~0.25 s breath, ~10 s hard cap, ~1.4 s interim previews) plus SSE streaming. Both modes run mid-speech sentence committing (gated on an idle translator in Browser WebGPU). STT and translation run in separate Web Workers:

```mermaid
flowchart TD
  subgraph Capture["Audio Thread"]
    Mic["getUserMedia (mono downmix, EC/NS off)"]
    HPF["85 Hz High-Pass Filter"]
    Worklet["pcm-worklet.ts (16 kHz, 32 ms frames + telemetry)"]
    Mic --> HPF --> Worklet
  end

  subgraph Workers["Dedicated Web Workers"]
    VadW["vad.worker.ts (Silero VAD v5 WASM + VadFrameQueue + VadChunker)"]
    SttW["stt.worker.ts (Cohere 2.0 Nano WebGPU)"]
    MtW["translate.worker.ts (Qwen3-4B WebGPU, 2-slot KV reuse + TextStreamer)"]
    TtsW["tts.worker.ts (Supertonic 3 lazy hybrid WebGPU + WebCodecs AAC)"]
  end

  subgraph Pipeline["HostSpeechPipeline (Main Thread)"]
    SttQ["STT SerialQueue (cap 4)"]
    Clean["Clean, Corrections & Overlap Trim"]
    Clause["Clause Buffer (<=2 chunks, 160 chars, 1.8 s)"]
    MtQ["Translate SerialQueue (cap 4)"]
    Manual["Manual Text Input (auto-split >450 chars)"]
    Emit["Publish Caption / Interim (InterimCaptionController)"]
    Voice["BoothVoiceDispatcher (SerialQueue cap 4)"]
    SttQ --> Clean --> Clause --> MtQ --> Emit
    Manual --> MtQ
    Emit -. "parallel if Booth Voice on" .-> Voice
  end

  subgraph LocalOpt["Optional Local Server"]
    LocalStt["POST :8081/v1/audio/transcriptions"]
    LocalMt["POST :8080/v1/chat/completions"]
  end

  Worklet -- "MessageChannel (512-sample PCM)" --> VadW
  VadW -- "utterance" --> SttQ
  VadW -- "interim (~2 s)" --> SttW
  VadW -. "interim (single in-flight)" .-> LocalStt
  SttQ -- "high priority (preempts interim)" --> SttW
  SttQ -. "local mode" .-> LocalStt
  MtQ -- "high priority" --> MtW
  MtQ -. "local mode" .-> LocalMt
  Clause -. "buffered interim" .-> Emit
```

| Stage            | Browser WebGPU (Default)          | Local Server (Optional)              |
| ---------------- | --------------------------------- | ------------------------------------ |
| **STT**          | Cohere 2.0 Nano (~376 MB)         | `POST :8081/v1/audio/transcriptions` |
| **Translation**  | Qwen3-4B-Instruct-2507 (~2.90 GB) | `POST :8080/v1/chat/completions`     |
| **Interim text** | On (preemptible + streamed MT)    | On (abortable, SSE stream)           |
| **Booth voice**  | Supertonic 3 lazy (~401 MB, AAC)  | `POST :8082/v1/audio/speech` (auto)  |

_Uses uniform `q4f16` when `shader-f16` is available, else `q4` (~3.3 GB cached; `transcript_mode: "clean"` for STT)._

- **Clause buffering & mid-speech committing:** Holds incomplete fragments (Korean SOV clauses and English trailing conjunctions/prepositions, up to 2 chunks / 160 chars / 1.8 s in Browser; 1.1 s and 80 chars for Korean in Local Server) until the clause finishes, or flushes on stop or direction change. Completed sentences ahead of a trailing fragment flush immediately instead of waiting behind it. Both **Local Server** (`translateQueue.length < 2`) and **Browser WebGPU** (when translator is idle) commit confirmed punctuated sentences mid-speech (pairing 2 short sentences or committing 1 substantial sentence once trailing speech confirms the boundary), trimming already-committed text from `"Listening…"`. `InterimCaptionController` and `BoothVoiceDispatcher` (`src/client/lib/booth-controllers.ts`) manage interim transitions and the parallel cap-4 Booth Voice queue.
- **Live streaming & phone TTS:** Local Server streams `llama-server` SSE deltas (`stream: true`, throttled ~75 ms) into `interim.translatedText` on both Host and Listener screens. `SerialQueue` caps pending work at 4 jobs per stage (drops oldest). Listeners enter **paused** at **`1.10×`** default speed behind a one-tap **Start Audio** button (unmuted gesture unlock + `MediaSession` controls). Phones prefer natural system voices, chunk at ≤160 chars (≤65 chars for CJK/Korean), cap backlog at 4 lines, and accelerate smoothly (`+0.10×` at 1 queued line, `+0.20×` at 2+, max `1.6×`, reset once drained).
- **Glossary & prompting:** Includes all 66 Bible books (with spoken aliases), 387 KO→EN / 355 EN→KO church and theological terms, and dynamic Korean surname+title matching (36 surnames × 17 titles, requiring unspaced form for ambiguous 1-syllable surnames and book/verse cues for ambiguous EN person/book names), layered with **This Service** notes/overrides and a saved **Church Glossary** (`.txt` import/export; precedence: `weekly > church > surname+title > books > built-in`).
- **STT & MT inference:** Cohere Transcribe 2.0 runs unprompted (`transcript_mode: "clean"` in Browser WebGPU); final STT utterances pass conservative church-term cleanup and Korean spoken verse-number normalization (`applyConservativeSttCorrections`; interim previews run `cleanTranscriptText` only). Both Browser and Local MT build prompts once and keep rules/topic/notes static in `system` for KV-cache reuse (`translate.worker.ts` pre-warms the real directional system prompt during preload and preserves a 2-slot LRU directional prefix KV cache on `@huggingface/transformers@4.4.0` GA, cutting WebGPU TTFT by ~53%), passing the last 1 line and up to 16 matched terms in `user` (`64–384` max tokens). Wedged WebGPU workers (`stt`, `translate`, `tts`) terminate on timeout (`crashOnTimeout`) for clean retry, and `clearPendingWork()`/`resetContext()` abort in-flight Local Server final requests.
- **Readiness gating, staged handoff & explicit fallback:** In both modes, starting the mic before models finish loading opens the live level meter while pausing STT/translation until ready (manual text gates only on the translator). Local Server errors never silently download Browser WebGPU weights: `503` loading/downloading and unreachable dropouts auto-pause, clear pending work, and auto-recover via 2 s polling with **Retry** and explicit **Switch to Browser** actions. Switching modes while the active backend is healthy uses make-before-break handoff, and cutting over `Browser → Local` terminates the WebGPU workers once idle to immediately reclaim GPU memory.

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

Emitted clips must be `>= 0.45 s` with `>= 6` voiced frames and `>= 20%` voiced ratio (keeping a `160 ms` tail). In **Local Server** mode, `LOCAL_VAD_OPTIONS` tightens those thresholds to `550 ms` hang, `5.5 s` soft split / `250 ms` breath, `10 s` hard cap, and `1.4 s` interim interval.

### Local Server Helper (`bun run local-ai`)

Starts local STT (`:8081`, `llama-server` with `q8_0` KV + `--cache-ram 0`), LLM (`:8080`, `llama-server` with `q8_0` KV, `--cache-reuse 256`, `--cache-ram 256`, `-c 2048`, `-fa on`, `--no-webui`, `-ngl all`, plus `--swa-full` for Gemma 4), and optional **Supertonic 3 TTS** (`:8082`, `scripts/supertonic-tts.ts` + shared `src/shared/supertonic.ts`, isolated so TTS crashes never take down STT/LLM; auto hybrid WebGPU for `vector_estimator` when wired headroom stays ≥2.0 GB else 4-thread CPU, conditioned in-memory `44.1 kHz` WAV encoded in the Host browser via WebCodecs `64→32→24 kbps` AAC; opt out via `--no-tts` / `LOCAL_TTS=0`) in parallel behind a loopback CORS + Private Network Access proxy (`CORS_ORIGINS`). Bare `bun run local-ai` auto-selects `light` (`<20 GiB`), `balanced` (`20–31 GiB`), or `best` (`≥32 GiB`), accepts concise CLI flags (`bun run local-ai [light|balanced|best]`, `-i`/`--interactive`, `--offline`, `--no-tts`, `--tts-cpu`, `--idle-sleep <m>`, `--idle-exit <m>`, `-v`, `-h`), uses two-tier idle shutdown (**45 min** sleep releases both `llama-server` Metal memory and Supertonic 3 ONNX sessions with transparent wake; **90 min** total idle exits cleanly; `POST`-only idle tracking exempts `GET /v1/models` and `/health`), and checks macOS `vm.global_user_wire_limit` vs `vm_stat` wired usage at startup (including `+0.45 GB` when GPU TTS is active) to warn before starving `coreaudiod`:

```mermaid
flowchart LR
  Browser["Booth Browser (HTTPS or localhost:8787)"]

  subgraph Helper["bun run local-ai (127.0.0.1)"]
    ProxyStt["CORS + PNA Proxy (:8081, Max-Age 600s)"]
    ProxyLlm["CORS + PNA Proxy (:8080, Max-Age 600s)"]
    ProxyTts["CORS + PNA Proxy (:8082, Max-Age 600s)"]
    SttSrv["STT Server (llama-server, q8_0 KV, --cache-ram 0)"]
    LlmSrv["LLM Server (llama-server, -c 2048, q8_0 KV, --cache-ram 256)"]
    TtsSrv["TTS Server (Supertonic 3 auto hybrid WebGPU/CPU, conditioned 44.1 kHz WAV)"]
    ProxyStt -- "ephemeral port" --> SttSrv
    ProxyLlm -- "ephemeral port" --> LlmSrv
    ProxyTts -- "ephemeral port" --> TtsSrv
  end

  Browser -- "POST /v1/audio/transcriptions" --> ProxyStt
  Browser -- "POST /v1/chat/completions" --> ProxyLlm
  Browser -- "POST /v1/audio/speech" --> ProxyTts
```

Proxies validate `Origin` against `CORS_ORIGINS`, cache `OPTIONS` preflights (`Access-Control-Max-Age: 600`) with `Access-Control-Allow-Private-Network: true`, tag responses with `X-Gnt-Local-Ai` (so duplicate `bun run local-ai` runs detect an active instance cleanly), reset the idle-exit countdown on forwarded API requests (skipping `OPTIONS` and `/health`), and return per-server `503` loading/downloading status until `/health` passes. Per-server `[TAG] Ready` lines print as each child finishes along with a clickable Broadcast console URL. Startup errors fail fast with the child's log tail; mid-service crashes auto-restart only the crashed server (up to 3 times in 60 s with backoff), and shutdown escalates to `SIGKILL` after 3 s.

CLI flags (`bun run local-ai --help`) override the equivalent environment variables below:

| Env Var                                    | Values / Presets                                                                          | Default                                                                   |
| ------------------------------------------ | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `LOCAL_AI_PRESET`                          | `light` (`<20 GiB`), `balanced` (`20–31 GiB`), `best` (`≥32 GiB`) (or positional arg)     | auto-selected by `totalmem()`                                             |
| `LOCAL_TTS`                                | `1` / `true` or `0` / `false` (`--no-tts`) — auto-start Supertonic 3 TTS server           | `1` (enabled)                                                             |
| `TTS_DEVICE`                               | `auto`, `gpu`, or `cpu` (`--tts-cpu`) — hybrid WebGPU (`vector_estimator`) vs 4-core CPU  | `auto` (GPU when ≥2.0 GB wired headroom)                                  |
| `TTS_PORT` / `TTS_MODEL_DIR` / `TTS_STEPS` | TTS proxy port, cache directory, and flow-matching steps (`1–20`)                         | `8082` / `~/.cache/good-news-translator/supertonic-3` / `8` GPU · `5` CPU |
| `LOCAL_AI_IDLE_SLEEP_SECONDS`              | Idle seconds before LLM/STT & TTS release GPU/ONNX memory (`--idle-sleep <m>`, `0` = off) | `2700` (45 min)                                                           |
| `LOCAL_AI_IDLE_EXIT_SECONDS`               | Idle seconds before shutting down all servers (`--idle-exit <m>`, `0` = off)              | `5400` (90 min)                                                           |
| `STT_PRESET`                               | `cohere-transcribe-2.0`, `cohere-transcribe-2.0-nano`                                     | from `LOCAL_AI_PRESET`                                                    |
| `LLM_PRESET`                               | `gemma4-26b-a4b` (`UD-IQ4_XS`), `gemma4-26b-a4b-q2` (`UD-Q2_K_XL`), `qwen3-4b` (`Q4_K_M`) | from `LOCAL_AI_PRESET`                                                    |
| `OFFLINE`                                  | `1` / `true` (`--offline`) — cached models only, passes `--offline` to `llama-server`     | off                                                                       |
| `LLM_MODEL` / `STT_MODEL`                  | Local `.gguf` file path passed via `-m`                                                   | unset (`-hf` preset)                                                      |
| `LLM_REPO` / `STT_REPO`                    | Override Hugging Face `-hf` repo/quant (e.g. `unsloth/gemma-4-26B-A4B-it-GGUF:Q8_0`)      | preset repo                                                               |
| `LLM_CTX_SIZE` / `LLM_KV_TYPE`             | Context tokens (`512–131072`) / KV cache type (`f16`, `q8_0`, `q4_0`)                     | `2048` / `q8_0`                                                           |
| `LLM_PORT` / `STT_PORT` / `CORS_ORIGINS`   | Proxy bind ports and comma-separated allowed browser origins                              | `8080` / `8081` / app + localhost                                         |
| `LOCAL_AI_VERBOSE`                         | `1` / `true` (`-v`, `--verbose`) — stream full `[LLM]` / `[STT]` / `[TTS]` child logs     | off (clean summary)                                                       |

Compare off-the-shelf models, prompts, and inference settings with `bun run eval-stt` and `bun run eval-translation`.

## Live Room & Relay

Each room ID (e.g. `sunday`) maps to one `TranslationRoom` SQLite Durable Object:

- **Auth:** Passcodes hash with SHA-256 (`gnt-v1:<roomId>:<passcode>`), sent via `Sec-WebSocket-Protocol` (`auth.<hash>`) or `x-host-token`. Optional `HOST_PASSCODE` secret restricts hosting (with per-isolate failure throttling); >10 auth failures/min per room (persisted in DO storage across hibernation) return `429` with `Retry-After`. Public `GET /status` never records auth failures, active connected hosts cannot be hijacked past TTL, and `/ws/*` rejects cross-origin browser upgrades.
- **Keepalive & reconnect:** Clients ping every 25 s; the DO auto-replies `pong` while hibernated. `RoomClient` enforces an 8 s timeout (4 s on wake), backs off with ±30% jitter up to 10 s, drops expendable `interim` frames above `64 KB` bufferedAmount, verifies host credentials via `GET /api/rooms/:roomId` (`x-host-token`) on failed reconnects (stopping cleanly on `403`/`429`/`isHost: false`), reconnects on visibility/online/bfcache (`pageshow`) changes, and requests delta snapshots (`?since=<seq>&epoch=<createdAt>`) for listeners.
- **Storage & audio fan-out:** Schema initializes lazily (`PRAGMA user_version`), multi-statement writes run inside `transactionSync`, and idle expiry with 0 sockets calls `deleteAll()`. Deduplicated by `id`, capped at **200** segments (and `768 KB` per WS `snapshot`), deleted by alarm after **2 hours** idle with no host. Listener `presence` updates coalesce over `500 ms`. Authenticated hosts may broadcast binary `"GNTA"` audio frames (≤`256 KB` payload, MP4/AAC or WAV) when `live && boothAudio` — clips are never stored in SQLite, while an in-memory ring buffer of the last **5** clips (`≤1 MiB`) replays missed audio on listener delta reconnects and clears on `end`, `clear`, reclaim, delete, or last-host disconnect.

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

  Note over Host,Phone: 2. Live Caption & Audio Relay
  Host->>DO: booth_audio (enabled=true, when live & TTS ready)
  DO-->>Phone: status (live, boothAudio=true)
  Host->>DO: interim (draft source/translation)
  DO-->>Phone: interim (not persisted, excludes sender)
  Host->>DO: publish (id, srcLang, tgtLang, sourceText, translatedText, hasAudio?)
  Note over DO: Dedup by id, insert SQLite, prune seq <= seg.seq - 200
  DO-->>Phone: segment (+ status live if newly live)
  DO-->>Host: segment (+ status live if newly live)
  Host->>DO: binary GNTA audio frame (optional, <=256 KB)
  DO-->>Phone: binary audio frame (not stored, listeners only)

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

- **Limits:** `16 KB` WS frame · `256 KB` binary audio frame · `768 KB` WS snapshot · `2,000` chars text/glossary (`128 KB` `.txt` import) · `600` chars notes · `200` chars topic · `2–32` chars room ID · `64` chars segment ID · `4 KB` claim body · `128` chars passcode · `200` segments · `2 h` idle TTL.
- **Caching & headers:** `HostView` is code-split from listener phones (keeping the built-in glossary out of the phone entry bundle). Hashed JS/CSS/worker bundles emit under `/assets/*` with a single immutable cache rule and a content-hashed `sw.js` (`gnt-shell-<hash>`, scoping `caches.match` to the active cache and refusing to cache SPA HTML fallback responses for static assets). `public/_headers` sets `COOP: same-origin`, `COEP: credentialless`, `X-Frame-Options: DENY`, `Strict-Transport-Security`, `Permissions-Policy`, and a strict `Content-Security-Policy` (no inline scripts; theme initialization lives in `public/theme-init.js`); `/api/*` and non-101 `/ws/*` responses add `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, and `Referrer-Policy: no-referrer`.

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

| Path                     | Responsibility                                                                                                           |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| `src/client/`            | App entry (`main.tsx`, `App.tsx`), stylesheet (`styles.css`), and PWA service worker (`sw.ts`)                           |
| `src/client/components/` | React 19 UI (`HostView`, `host/HostComposer`, `ListenerView`, `ListenerDock`, `ModalDialog`, `QrCode`, `TranscriptFeed`) |
| `src/client/lib/`        | Worker RPC, audio/VAD, pipeline, WS client, TTS, wake lock, storage, transcript export, i18n                             |
| `src/client/workers/`    | `stt`, `translate`, `tts`, `vad` (Silero + `VadChunker`), `pcm-worklet`, `worker-utils`                                  |
| `src/worker/`            | Cloudflare Worker router (`index.ts`), `TranslationRoom` DO (`room.ts`), and `room-state.ts`                             |
| `src/shared/`            | `protocol.ts`, `voices.ts`, `vad.ts`, `glossary.ts`, `transcript.ts`, `ai.ts`, `supertonic.ts`, `audio-codec.ts`         |
| `scripts/`               | `build.ts`, `dev.ts`, `local-ai.ts`, `supertonic-tts.ts`, `local-utils.ts`, STT & translation evals                      |
| `test/`                  | `bun test` suites (6 files)                                                                                              |
| `public/`                | Icons, `manifest.webmanifest`, `theme-init.js`, `_headers`                                                               |

## Licensing & Attributions

© 2026 **Good News Translator**. Original code is all rights reserved unless a `LICENSE` file is added. Third-party licenses:

| Model (Booth Host Only)                                                                                                                                                                          | Creator / Port                              | License    |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------- | ---------- |
| [`Cohere Transcribe 2.0 Nano (ONNX)`](https://huggingface.co/onnx-community/cohere-transcribe-2.0-nano-ONNX) / [`Cohere 2.0 (GGUF)`](https://huggingface.co/ggml-org/cohere-transcribe-2.0-GGUF) | Cohere Labs / `onnx-community` / `ggml-org` | Apache-2.0 |
| [`Qwen3-4B-Instruct-2507-ONNX`](https://huggingface.co/onnx-community/Qwen3-4B-Instruct-2507-ONNX) / [`GGUF`](https://huggingface.co/unsloth/Qwen3-4B-Instruct-2507-GGUF)                        | Alibaba / `onnx-community` / `unsloth`      | Apache-2.0 |
| [`Gemma 4 26B-A4B (GGUF)`](https://huggingface.co/unsloth/gemma-4-26B-A4B-it-GGUF) _(Local)_                                                                                                     | Google / `unsloth`                          | Apache-2.0 |
| [`Supertonic 3 (ONNX)`](https://huggingface.co/Supertone/supertonic-3) _(Local CPU TTS)_                                                                                                         | Supertone                                   | OpenRAIL-M |
| [`silero-vad`](https://huggingface.co/onnx-community/silero-vad)                                                                                                                                 | Silero Team / `onnx-community`              | MIT        |

| Open-Source Software                                                                                                                                   | License           |
| ------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------- |
| [`react`](https://react.dev), `react-dom`, [`onnxruntime-web`](https://onnxruntime.ai), [`uqr`](https://github.com/unjs/uqr), [`bun`](https://bun.com) | MIT               |
| [`@huggingface/transformers`](https://huggingface.co/docs/transformers.js)                                                                             | Apache-2.0        |
| [`wrangler`](https://developers.cloudflare.com/workers/wrangler/)                                                                                      | MIT OR Apache-2.0 |

> Phone `speechSynthesis` voices follow browser and OS terms.
