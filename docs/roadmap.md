# Roadmap

Planned upgrades ordered by priority — starting with near-term **Korean → English** speed and accuracy gains that help every browser user, followed by hardware-gated Mac Studio upgrades, future multi-language expansion, and optional offline LAN relay. All quality and latency work stays strictly within **prompt tuning, inference tuning, and off-the-shelf model selection** (no model fine-tuning — see [Architecture](./architecture.md#booth-ai-pipeline)). Current baseline numbers come from [benchmark.md](./benchmark.md) (`Apple M5 Pro`, 24 GB unified memory).

> See also: [README](../README.md) · [Architecture](./architecture.md) · [Benchmarks](./benchmark.md)

## Overview

| Priority | Upgrade                                                      | Mode                  | Waiting On                                                               | Rollout Scope                                                             |
| -------- | ------------------------------------------------------------ | --------------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------- |
| **P1**   | Faster, smaller Browser STT (`Cohere Transcribe 2.0`)        | Browser (WebGPU)      | `@huggingface/transformers@4.4.0` stable with `cohere_asr_v2`            | Replace Whisper Turbo default (keep Whisper if needed)                    |
| **P2**   | Prompt and inference tuning (Browser `Default`)              | Browser / Local       | Ready now (prompt/KV); new 3B–4B / small-MoE ONNX models for model swap  | Tune prompts/decoding & cut prefill TTFT; swap `Qwen3-4B` after eval pass |
| **P3**   | Higher-capacity Local Server models (`Mac Studio` Max/Ultra) | Local Server          | Mac Studio hardware upgrade (36–512 GB unified memory)                   | Higher-precision `Gemma 4`, `31B` dense, or `122B` MoE                    |
| **P4**   | Multi-language support (beyond KO ↔ EN)                      | Browser / Local / App | Need for additional church languages after KO ↔ EN baseline is dialed in | Per-language packs, i18n, eval suites; optional multi-target rooms later  |
| **P5**   | Offline / Local-LAN relay mode (no internet)                 | Local Server / LAN    | Need for offline sanctuaries                                             | Optional `Bun.serve` relay, offline `-m` paths, QR origin                 |

---

## Priority 1 — Faster, Smaller Browser STT (`Cohere Transcribe 2.0`)

**Why it matters:** Helps **every** default Browser-mode user with zero extra hardware or server setup, and frees VRAM for P2.

Direct Microsoft Edge WebGPU testing on M5 Pro (`bun run eval-stt-webgpu`, `shader-f16=true`, 64-clip `fast`) showed Cohere's Conformer architecture runs **3.4× faster** than Whisper Turbo:

- **`cohere-transcribe-03-2026-ONNX` (v1, `q4f16`, ~1.54 GB):** **209 ms mean** (`354 ms` p95, `27.6×` RTF) vs. **686 ms mean** (`881 ms` p95, `8.4×` RTF) for tuned `whisper-large-v3-turbo` (`fp16`+`q4f16`), with `0.00%` noisy EN WER and `3.08%` real EN WER.
- **Why v1 was not shipped:** Older v1 weights trailed Whisper Turbo on Korean (`5.56%` vs `2.78%` sermon KO; `7.84%/10.13%` vs `3.27%/8.86%` moderate/harsh KO).

| Candidate                                                                                                                              | Size (`q4f16`) | Expected Win                                                                   |
| -------------------------------------------------------------------------------------------------------------------------------------- | -------------: | ------------------------------------------------------------------------------ |
| [`onnx-community/cohere-transcribe-2.0-nano-ONNX`](https://huggingface.co/onnx-community/cohere-transcribe-2.0-nano-ONNX) (Apache-2.0) |    **~371 MB** | **4× smaller** than Whisper Turbo (~1.47 GB), freeing ~1.1 GB of browser VRAM. |
| [`onnx-community/cohere-transcribe-2.0-ONNX`](https://huggingface.co/onnx-community/cohere-transcribe-2.0-ONNX) (Apache-2.0)           |   **~1.61 GB** | Local v3 hit `0.00%` harsh/organ KO CER and `8/8` raw silence cleanliness.     |

- **Waiting on:** `@huggingface/transformers@4.4.0` stable release with `cohere_asr_v2` support (`package.json` is on `^4.3.2`; `4.4.0-next.1` is on `next`).
- **Potential rollout:**
  1. Benchmark both v2 ONNX models with `bun run eval-stt-webgpu --profile full` (pass `max_new_tokens: 256` to avoid short default caps).
  2. Confirm Korean accuracy matches local v3 inside the ~100–250 ms latency envelope.
  3. Switch the Browser default — noting Cohere ignores Whisper-style `prompt` biasing, so keep Whisper available if custom-name prompting is needed.

---

## Priority 2 — Prompt and Inference Tuning (Browser `Default`)

**Why it matters:** Actionable without model fine-tuning or new hardware. Browser mode shares Chromium/WebGPU buffer limits regardless of host RAM, so quality and speed gains must come from **prompt tuning**, **inference tuning**, and off-the-shelf model selection inside a **~4 GB** total budget. Once P1 frees ~1.1 GB via Cohere Nano, `Default` gains more room for a stronger translator.

- **Signal from v3 benchmarks:**
  - Edge WebGPU profiling showed `672 ms` of `1,142 ms` (`59%`) goes to prompt prefill/TTFT (no KV-cache reuse in Transformers.js `pipeline`).
  - `Qwen3-4B` hits **100% EN→KO**, but trails `Gemma 4 26B-A4B` on KO→EN Holdout (**56.2 vs. 73.2 `chrF++`**, **91.0% vs. 100.0% pass**, **4.39/4.49 vs. 4.93/4.96 judge avg**), with recurring misses on `church-title`, `pro-drop`, and `stt-noise`.
- **Prompt & inference levers (no fine-tuning):**
  1. **Prompt tuning:** Tighten system instructions, church-title/honorific rules, pro-drop recovery cues, and glossary matching/STT post-corrections; validate every change on the locked 96-item suite (`--suite all --runs 3`) with zero EN→KO regression.
  2. **Inference tuning:** Reduce WebGPU prefill/TTFT via KV-cache prefix reuse (when supported by Transformers.js) and leaner static prompt tokens; revisit decoding parameters (`temperature`, dynamic `max_tokens`, and VAD/clause-buffering thresholds) as models change.
  3. **Off-the-shelf model watch:** Benchmark next-gen compatible 3B–4B / small-MoE ONNX exports against `Qwen3-4B` (~2.89 GB) on the 96-item suite plus blind cross-judging before changing defaults.

| Tier      | Candidate                                                          | Size (`q4f16`) | Waiting On                                                                                                                               |
| --------- | ------------------------------------------------------------------ | -------------: | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `Default` | Next-gen 3B–4B / small-MoE ONNX (`Qwen3.5` / `Gemma 4` successors) |      ~2–3.5 GB | New compatible ONNX export that passes the **96-item** anti-hallucination and glossary suite (`Gemma 4 E4B` failed Ps 23:2-3 expansion). |

---

## Priority 3 — Hardware-Gated: Mac Studio Local Server Upgrades

**Waiting on:** Upgrading the AV booth from **M5 Pro (24 GB, 307 GB/s)** to a Mac Studio. Browser mode stays capped by Chromium/WebGPU regardless of host RAM, so this applies only to **Local Server** mode.

| Hardware                        | Unified Memory | Bandwidth    | vs. M5 Pro |
| ------------------------------- | -------------- | ------------ | ---------- |
| **M5 Pro** _(current baseline)_ | 24 GB          | 307 GB/s     | 1.0×       |
| **Mac Studio M4 Max / M5 Max**  | 36–128 GB      | 460–614 GB/s | ~1.5–2.0×  |
| **Mac Studio M3 Ultra**         | 96–512 GB      | 819 GB/s     | ~2.7×      |
| **Mac Studio M5 Ultra**         | 96–512 GB      | 1,200 GB/s   | ~3.9×      |

### Potential Rollout by Machine Tier

Because `Gemma 4 26B-A4B` (`UD-IQ4_XS`) already achieves **100.0% Holdout / 97.9% Dev** at **~0.50 s/line** and `Cohere Transcribe 2.0` (`Q8_0`) hits **~0.21 s/line** with `0.00%` harsh/organ KO CER, upgrades focus on removing 4-bit quantization loss and unlocking optional larger off-the-shelf models:

| Tier                  | Translation LLM                                                                                          | STT                                                                                   | Est. Latency\*        |
| --------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | --------------------- |
| **Max (36–64 GB)**    | `Gemma 4 26B-A4B` **`Q8_0`** (~27 GB) or `UD-Q6_K_XL` (~23 GB)                                           | Keep `cohere-transcribe-2.0` `Q8_0` (or `whisper-large-v3` for custom-name prompting) | ~0.35–0.55 s/line MT  |
| **Max (64–128 GB)**   | Optional `Gemma 4 31B` Dense `UD-Q4_K_XL` (~19 GB) or `Qwen3.5-35B-A3B` `Q8_0` (~37 GB)                  | Same                                                                                  | ~1.1–1.5 s/line (31B) |
| **Ultra (96–512 GB)** | A/B test `Gemma 4 31B` (`UD-Q4_K_XL` / `Q8_0`) and `Qwen3.5-122B-A10B` (`UD-Q4_K_XL`, ~77 GB on 128 GB+) | Same                                                                                  | ~0.6–1.0 s/line       |

_\*Bandwidth estimates for `llama.cpp` Metal; validate on target hardware. On 64 GB+, switch KV cache to `f16` and optionally compare `mlx-lm` / `vllm-mlx` (~15–25% faster MoE decode on Apple Silicon). Full `whisper-large-v3` drops from `592 ms` on M5 Pro into ~200–350 ms on Mac Studio._

### Commands to Validate on Mac Studio

`scripts/local-ai.ts` already supports model overrides with no code changes:

```bash
# Run with an upgraded Local Server model
LLM_REPO=unsloth/gemma-4-26B-A4B-it-GGUF:Q8_0 bun run local-ai
STT_PRESET=whisper-large-v3 LLM_REPO=unsloth/gemma-4-26B-A4B-it-GGUF:Q8_0 bun run local-ai

# Benchmark on the 96-item translation suite (uses --preset for server flags)
bun run eval-translation --spawn --preset gemma4-26b-a4b --hf unsloth/gemma-4-26B-A4B-it-GGUF:Q8_0 --label gemma4-26b-q8 --suite all --runs 3 --out /tmp/eval-gemma4-26b-q8.json
bun run eval-translation --spawn --preset gemma4-26b-a4b --hf unsloth/gemma-4-31B-it-GGUF:UD-Q4_K_XL --label gemma4-31b-q4 --suite all --runs 3 --out /tmp/eval-gemma4-31b-q4.json
bun run eval-translation --spawn --preset qwen35-9b --hf unsloth/Qwen3.5-122B-A10B-GGUF:UD-Q4_K_XL --label qwen35-122b-q4 --suite all --runs 3 --out /tmp/eval-qwen35-122b-q4.json
bun run eval-translation --compare /tmp/eval-gemma4-26b-q8.json /tmp/eval-gemma4-31b-q4.json /tmp/eval-qwen35-122b-q4.json
```

---

## Priority 4 — Future: Multi-Language Support (Beyond KO ↔ EN)

**Status:** Planned for the future — the app stays primarily **Korean → English** (with reverse **English → Korean**), and expands to additional languages once KO ↔ EN speed and prompt/inference tuning are settled.

**What is already ready:** Core plumbing is language-map driven — `SUPPORTED_LANGUAGES` in [protocol.ts](../src/shared/protocol.ts), `LANGUAGE_CODES` / `bcp47` voice selection in [tts.ts](../src/client/lib/tts.ts), per-segment `srcLang`/`tgtLang` fields on the wire, and `<select>` dropdowns in [HostView.tsx](../src/client/components/HostView.tsx) when more than two languages are registered.

### Potential Rollout

1. **Modularize language packs (`src/shared/ai.ts`):** Pull hardcoded KO/EN logic into per-language / per-pair configs:
   - Built-in Bible-book and church-term glossaries (e.g. Spanish, Mandarin Chinese, Japanese, Vietnamese paired with English), plus script-appropriate matching rules (compound spacing, CJK boundaries, plural/possessive handling).
   - Prompt rules, STT biasing priority terms, hallucination filters, and conservative post-corrections (scoping Korean-specific fixes like `보열`/`회계` strictly to `ko`).
   - Clause-completion buffering (generalizing Korean SOV buffering so non-SOV languages bypass it or provide their own incomplete-clause patterns).
   - Per-language output token multipliers in `computeMaxTranslationTokens`.
2. **UI localization (`src/client/lib/i18n.ts`):** Extend the UI language switcher and dictionaries beyond `en` and `ko`.
3. **Model & device-voice validation:** Confirm off-the-shelf multilingual STT (`Whisper Turbo` / `Cohere Transcribe 2.0`), translation LLM (`Qwen3-4B` / `Gemma 4 26B-A4B`), and phone `speechSynthesis` voice coverage for each added language (no fine-tuning).
4. **Per-language eval suites (`scripts/`):** Add sermon STT + translation dev/holdout fixtures (including anti-hallucination and glossary checks) before shipping a new language pair.
5. **Optional simultaneous multi-target rooms (later):** Extend the booth pipeline and `TranslationRoom` relay to translate a single spoken sermon into multiple target languages at once and let listeners pick their preferred target language in `ListenerView`.

---

## Priority 5 — Optional: Offline / Local-LAN Relay Mode

**Status:** Optional — normal deployments should keep the Cloudflare Workers + Durable Objects relay (real HTTPS, working Screen Wake Lock, PWA support, built-in QR code, and no Wi-Fi client-isolation issues). Revisit only if a sanctuary lacks reliable internet during services.

**Why it is feasible:** The Worker surface is tiny ([index.ts](../src/worker/index.ts): `/api/health`, `/api/rooms*`, `/ws/:roomId`, and static assets), and the client uses relative URLs against `location.host`. Audio never leaves the booth computer; only short caption JSON frames traverse the relay.

### Hardware & One-Time Prep (Baseline)

- **Booth Mac:** Apple Silicon with **24 GB+ unified memory** for `cohere-transcribe-2.0` + `gemma4-26b-a4b` (~17.3 GB RAM; or **8–16 GB** with `cohere-transcribe-2.0-nano` + `qwen3-4b`, ~4.0 GB RAM), ~25–30 GB free disk, automatic sleep disabled, and a USB audio interface or soundboard aux feed.
- **Network:** Dedicated Wi-Fi 6/6E router (no WAN required) with **AP / client isolation OFF**, booth Mac wired over Ethernet with a DHCP reservation (e.g. `192.168.10.10`), and macOS Firewall allowing incoming connections on port `8787`.
- **One-time downloads (while online):** `brew install llama.cpp` (plus `brew install whisper.cpp` for Whisper presets that skip re-downloading once cached in `~/.cache/good-news-translator/`), `bun install --frozen-lockfile && bun run build`, pre-download AI models via `bun run local-ai` (or a local GGUF via `LLM_MODEL`), and open `http://localhost:8787/host` once so the browser caches `onnx-community/silero-vad`.
- **Today's zero-code LAN run:**
  ```bash
  # Terminal 1: Local AI servers (use LLM_MODEL=/path/to/model.gguf + STT_PRESET=whisper-large-v3-turbo for strict offline startup)
  bun run local-ai

  # Terminal 2: Serve built app + WebSocket relay on the LAN (host uses http://localhost:8787/host)
  bunx wrangler dev --ip 0.0.0.0 --port 8787
  ```
- **Rehearsal & plain-HTTP caveats:** Print two QR codes — Wi-Fi join + `http://<booth-lan-ip>:8787/r/sunday` (the built-in QR uses `location.origin`, which is `localhost:8787` on the host). Test with Airplane Mode + Wi-Fi ON and again with cellular ON (phones may warn _"No Internet Connection"_ and must tap **Stay Connected / Use Without Internet**). WebSockets, captions, and `speechSynthesis` work over plain HTTP; Screen Wake Lock, Service Worker / PWA install, and some share/clipboard APIs require HTTPS.

### Potential Code Improvements

- **Lightweight `Bun.serve` LAN relay:** Replace `wrangler dev` with a small local server reusing `src/shared/protocol.ts` and `src/shared/room-state.ts` (in-memory or `bun:sqlite`) to drop the Wrangler runtime dependency on the booth Mac.
- **Strict offline model flags:** Add a local `-m` model-path / offline override for Cohere `llama-server` STT presets in [local-ai.ts](../scripts/local-ai.ts) (today `LLM_MODEL` covers the LLM and Whisper skips cached files, while Cohere uses `-hf`), and optionally bundle/serve `silero-vad` locally instead of falling back to RMS VAD when uncached.
- **QR origin override:** Allow configuring the listener share base URL in [HostView.tsx](../src/client/components/HostView.tsx) so a booth opened at `http://localhost:8787/host` generates a QR code pointing to `http://<booth-lan-ip>:8787/r/<roomId>`.

---

## Evaluated & Ruled Out

- **Model fine-tuning / LoRA adapters:** Excluded by design — this project only pursues prompt tuning, inference tuning, and unmodified off-the-shelf models (see [Architecture](./architecture.md#booth-ai-pipeline)).
- **`whisper-large-v3-ONNX` in Browser:** ~1.88 GB with a 32-layer decoder (~2× slower than Turbo in WebGPU) for only a modest KO gain (`3.96%` vs `4.53%` Sermon KO locally).
- **`TranslateGemma 3 27B`:** Single-segment design does not use sermon topic, 1-line context, Korean pro-drop recovery, or STT typo repair, and dense 27B is slower than MoE.
- **`Qwen3-ASR 1.7B`:** Degraded on harsh sanctuary clips (`8.86%` KO, `16.67%` EN noisy) and emitted `嗯。` on silence in `v3`.
- **Korean-only Whisper fine-tunes:** Hurt English accuracy in bidirectional `KO ↔ EN` services.
- **Custom / non-commercial Korean 30B+ models (`Kanana-2 30B-A3B`, `EXAONE 4.0 32B`, `Solar Pro 2 31B`):** Strong Korean fluency, but licensing restrictions keep them out of default presets.
