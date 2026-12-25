# Roadmap

Planned upgrades in priority order — focusing first on **Korean → English** speed and accuracy, then hardware upgrades, future languages, and optional offline LAN mode. All quality work uses **prompt tuning, inference tuning, and off-the-shelf models only** (no model fine-tuning — see [Architecture](./architecture.md#booth-ai-pipeline)).

> See also: [README](../README.md) · [Architecture](./architecture.md) · [Benchmarks](./benchmark.md)

## Overview

| Priority | Upgrade                                               | Mode            | Waiting On                                                                    |
| -------- | ----------------------------------------------------- | --------------- | ----------------------------------------------------------------------------- |
| **P1**   | Faster, smaller Browser STT (`Cohere Transcribe 2.0`) | Browser WebGPU  | Stable `@huggingface/transformers@4.4.0` (WebGPU validated on `4.4.0-next.2`) |
| **P2**   | Prompt and inference tuning (Browser `Default`)       | Browser / Local | Ready now; newer 3B–4B / small-MoE ONNX for model swap                        |
| **P3**   | Higher-capacity Local Server models (`Mac Studio`)    | Local Server    | Mac Studio upgrade (36–512 GB unified memory)                                 |
| **P4**   | Multi-language support (beyond KO ↔ EN)               | All             | Need for additional church languages                                          |
| **P5**   | Offline / Local-LAN relay mode                        | Local / LAN     | Sanctuaries without reliable internet                                         |

---

## Priority 1 — Faster, Smaller Browser STT (`Cohere Transcribe 2.0`)

Helps every Browser-mode user with zero extra hardware and frees ~1.1 GB of cache/VRAM for P2 (with Nano). **Validated in an isolated Edge WebGPU sandbox on `@huggingface/transformers@4.4.0-next.2`** (`onnxruntime-web 1.31.1`, Metal-3, `shader-f16=true`; full numbers in [Benchmarks](./benchmark.md#browser-webgpu-edge-72-clip-fast)):

| Candidate (Apache-2.0)                                                                                     | Cache (`q4f16`) | Speed (`fast` / `full`) | Validated Outcome (`4.4.0-next.2` Sandbox)                                                                                                                      |
| ---------------------------------------------------------------------------------------------------------- | --------------: | ----------------------: | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`cohere-transcribe-2.0-nano-ONNX`](https://huggingface.co/onnx-community/cohere-transcribe-2.0-nano-ONNX) |     **~376 MB** |  **218 / 224 ms** (28×) | **Default candidate.** **3.1× faster** & **4× smaller** than Whisper Turbo; `8/8` silence, `6/8` short, `3.1 s` warm load, `0` warnings.                        |
| [`cohere-transcribe-2.0-ONNX`](https://huggingface.co/onnx-community/cohere-transcribe-2.0-ONNX)           |        ~1.62 GB |      388 / 420 ms (15×) | **Optional high-noise preset.** `0.00%` harsh & `0.00%` organ CER (`full`), `8/8` silence, `7/8` short, `10.8 s` warm load; `1.48 GB` transient load heap peak. |

- **Confirmed working on Edge WebGPU:**
  - `0` console warnings/errors and `0` empty non-silent outputs across 8 runs (72-clip `fast`, 207-clip `full`, `q4` fallback, and `transcript_mode: 'clean'`).
  - **`q4f16` vs `q4`:** `0/72` diffs on 2.0 and `1/72` on Nano — safe to keep `shader-f16 ? "q4f16" : "q4"`.
  - **Stability & multi-shard cache:** Flat latency and steady JS heap across 207 clips (`textMatches=true`), clean Cache API reload including 2.0's 2 encoder shards (`13` files).
  - **`transcript_mode: 'clean'`:** Dropped filler/repetition (`"and, and"` / `"you know,"`) on `2/72` clips with `0 ms` overhead and `0` KO/sermon regressions — recommended default.
  - **Tradeoff:** Raw KO CER (`4.81%` vs Whisper Turbo `2.78%`) mostly reflects written-out Korean numbers (`2장 4절` → `두 장 사 절`), and Cohere ignores `prompt` biasing (keep Whisper Turbo as an option for custom names/code-switching).
- **Still waiting on / remaining checks:**
  1. Stable `@huggingface/transformers@4.4.0` release on npm (production stays on `^4.3.2`).
  2. Integration validation before flipping the default: co-residence with `Qwen3-4B` inside the ~4 GB WebGPU budget (especially 2.0's `1.48 GB` load heap spike), 60–90 min GPU VRAM soak, and Chrome/Safari WebGPU smoke checks (only Edge Metal-3 was tested).

---

## Priority 2 — Prompt and Inference Tuning (Browser `Default`)

Actionable now with no fine-tuning or new hardware. Browser mode stays inside a **~4 GB** WebGPU budget (which grows once P1 frees ~1.1 GB).

- **Current bottlenecks:** WebGPU spends **59%** of `Qwen3-4B` latency (`672 / 1,142 ms`) on prompt prefill (no KV-cache reuse). On KO→EN Holdout, `Qwen3-4B` trails `Gemma 4 26B-A4B` (`56.2` vs `73.2 chrF++`, `91.0%` vs `100.0%`), mainly on `church-title`, `pro-drop`, and `stt-noise`.
- **Plan:**
  1. **Prompt tuning:** Refine system rules, church titles, pro-drop cues, glossary matching, and STT cleanup; validate on the 96-item suite with zero EN→KO regression.
  2. **Inference tuning:** Cut prefill via KV-cache reuse (when Transformers.js supports it) and leaner static prompts; tune decoding and VAD thresholds.
  3. **Model watch:** Benchmark compatible next-gen 3B–4B / small-MoE ONNX models (`Qwen3.5` / `Gemma 4` successors) on the 96-item suite before replacing `Qwen3-4B` (use `-OPT` external-data ONNX exports such as `Qwen3.5-*-ONNX-OPT` with `tokenizer_encode_kwargs: { enable_thinking: false }` — unoptimized `Qwen3.5` exports hit ~8.1 s WebGPU TTFT and monolithic 1.1–1.99 GB `.onnx` files hit WASM32 `std::bad_alloc`).

---

## Priority 3 — Mac Studio Local Server Upgrades

Applies only to **Local Server** mode (Browser mode stays limited by WebGPU).

| Machine Tier            | Memory    | Recommended Models                                                     | Est. MT Latency  |
| ----------------------- | --------- | ---------------------------------------------------------------------- | ---------------- |
| **M5 Pro** _(baseline)_ | 24 GB     | `Gemma 4 26B-A4B` `UD-IQ4_XS` + `Cohere 2.0` `Q8_0`                    | ~0.50 s/line     |
| **Max (36–64 GB)**      | 36–64 GB  | `Gemma 4 26B-A4B` `Q8_0` (~27 GB) or `UD-Q6_K_XL` (~23 GB)             | ~0.35–0.55 s     |
| **Max (64–128 GB)**     | 64–128 GB | Optional `Gemma 4 31B` (`UD-Q4_K_XL`) or `Qwen3.5-35B-A3B` `Q8_0`      | ~1.1–1.5 s (31B) |
| **Ultra (96–512 GB)**   | 96–512 GB | A/B test `Gemma 4 31B` and `Qwen3.5-122B-A10B` (`UD-Q4_K_XL`, 128 GB+) | ~0.6–1.0 s       |

_On 64 GB+, try `f16` KV cache and `mlx-lm` / `vllm-mlx`. Full `whisper-large-v3` drops from `592 ms` to ~200–350 ms._

```bash
# Already supported with no code changes:
LLM_KV_TYPE=f16 LLM_REPO=unsloth/gemma-4-26B-A4B-it-GGUF:Q8_0 bun run local-ai
bun run eval-translation --spawn --preset gemma4-26b-a4b --hf unsloth/gemma-4-26B-A4B-it-GGUF:Q8_0 --label gemma4-26b-q8 --suite all --runs 3 --out /tmp/eval-gemma4-26b-q8.json
```

---

## Priority 4 — Multi-Language Support (Beyond KO ↔ EN)

The app remains **Korean → English** first, with support to add more languages later. Core wire/UI scaffolding already handles >2 languages (`SUPPORTED_LANGUAGES` in [protocol.ts](../src/shared/protocol.ts), `bcp47` voice lookup in [tts.ts](../src/client/lib/tts.ts), and `<select>` dropdowns in [HostView.tsx](../src/client/components/HostView.tsx)).

1. **Language packs ([ai.ts](../src/shared/ai.ts)):** Split hardcoded KO/EN logic into per-language configs — Bible/church glossaries (e.g. Spanish, Mandarin, Japanese, Vietnamese), matching rules, and language-specific rules in `buildSermonSttPrompt`, `buildSermonTranslationMessages`, `isIncompleteClause`, and `computeMaxTranslationTokens`.
2. **UI localization ([i18n.ts](../src/client/lib/i18n.ts)):** Add dictionaries beyond `en` and `ko`.
3. **Model & voice checks:** Verify off-the-shelf STT, LLM, and phone `speechSynthesis` quality per language (no fine-tuning).
4. **Eval suites (`scripts/`):** Add per-language sermon dev/holdout fixtures before enabling defaults.
5. **Later — multi-target rooms:** Optionally fan out one sermon into multiple listener languages at once.

---

## Priority 5 — Offline / Local-LAN Relay Mode

Optional for sanctuaries without reliable internet; normal churches should keep the Cloudflare HTTPS relay (Wake Lock, PWA, QR codes). Audio already stays local — only caption text uses the relay.

- **Today's zero-code run:** Pre-cache models (`bun run local-ai`), then boot offline with `OFFLINE=1 bun run local-ai` (or local `-m` paths via `LLM_MODEL` / `STT_MODEL`). Use a dedicated Wi-Fi router (client isolation OFF, booth on Ethernet) and run `bun run build && bunx wrangler dev --ip 0.0.0.0 --port 8787`. Print Wi-Fi + `http://<booth-lan-ip>:8787/r/sunday` QR codes (plain HTTP skips Wake Lock / PWA install).
- **Future code upgrades:** Add a tiny `Bun.serve` LAN relay (drop Wrangler), bundled `silero-vad`, and a configurable QR base URL in [HostView.tsx](../src/client/components/HostView.tsx).

---

## Evaluated & Ruled Out

- **Model fine-tuning / LoRA adapters:** Excluded by design — prompt tuning, inference tuning, and off-the-shelf models only.
- **`whisper-large-v3-ONNX` in Browser:** ~2× slower than Turbo for minimal KO gain.
- **`TranslateGemma 3 27B`:** Dense/slower; lacks sermon topic, context, pro-drop, and typo repair.
- **`Qwen3-ASR 1.7B`:** Weak in harsh noise (`8.86%` KO / `16.67%` EN); leaked `嗯。` on silence.
- **Korean-only Whisper fine-tunes:** Hurt English accuracy in bidirectional services.
- **Non-commercial Korean 30B+ (`Kanana-2`, `EXAONE 4.0`, `Solar Pro 2`):** Licensing restricts default presets.
- **`HY-MT1.5-1.8B` as a shipped preset:** Tencent's HY-MT1.5 license explicitly excludes South Korea, the EU, and the UK (kept benchmark-only).
- **Smartphone Browser WebGPU "Light" preset (sub-4B ONNX):** `onnxruntime-web` holds weights in both WASM linear memory and WebGPU buffers (`~3.5–3.9×` disk size: `5.2–5.4 GB` `phys_footprint` even for `624 MB` `Whisper Small + Qwen3-0.6B-OPT` and `6.5–7.0 GB` for `1.86 GB` `Whisper Turbo q4f16 + Qwen3.5-2B-OPT`), exceeding iOS Safari's swapless `~1.5–2.5 GB` Jetsam tab cap on iPhones while sub-4B models drop sermon fidelity (`Qwen3.5-2B-OPT` `59.4%` Det-Pass / `45.5` Holdout `chrF++`; `≤1.5B` models `0–41.7%`; `Whisper Small` `7.26%` Serm KO CER — see [Benchmarks](./benchmark.md)).
