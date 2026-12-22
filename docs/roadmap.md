# Roadmap

Planned upgrades ordered by priority — from near-term improvements that help every browser user, to optional fine-tuning and hardware-gated Mac Studio upgrades. Current baseline numbers come from [benchmark.md](./benchmark.md) (`Apple M5 Pro`, 24 GB unified memory).

> See also: [README](../README.md) · [Architecture](./architecture.md) · [Benchmarks](./benchmark.md)

## Overview

| Priority | Upgrade                                                      | Mode              | Waiting On                                                                    | Rollout Scope                                              |
| -------- | ------------------------------------------------------------ | ----------------- | ----------------------------------------------------------------------------- | ---------------------------------------------------------- |
| **P1**   | Faster, smaller Browser STT (`Cohere Transcribe 2.0`)        | Browser (WebGPU)  | `@huggingface/transformers@4.4.0` stable with `cohere_asr_v2`                 | Replace Whisper Turbo default (keep Whisper if needed)     |
| **P2**   | Stronger Browser translation (`Heavy` & `Light`)             | Browser (WebGPU)  | New compatible 3B–4B / small-MoE ONNX models; Chrome Translator KO↔EN updates | Upgrade `Qwen3-4B` / `HY-MT1.5` or `Light` after eval pass |
| **P3**   | Custom KO→EN LoRA fine-tuning (`Qwen3-4B`)                   | Local / (Browser) | Need + approval + 500–2,000+ disjoint sermon pairs                            | Optional `--lora` adapter for 8–16 GB laptops              |
| **P4**   | Higher-capacity Local Server models (`Mac Studio` Max/Ultra) | Local Server      | Mac Studio hardware upgrade (36–512 GB unified memory)                        | Higher-precision `Gemma 4`, `31B` dense, or `122B` MoE     |

---

## Priority 1 — Next Up: Faster, Smaller Browser STT (`Cohere Transcribe 2.0`)

**Why it matters:** Helps **every** default Browser-mode user with zero extra hardware or server setup.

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

## Priority 2 — Watch & Evaluate: Better Browser Translation (`Heavy` & `Light`)

**Why it matters:** Browser mode shares Chromium/WebGPU buffer limits regardless of host RAM, so quality gains must fit inside a **~4 GB** total budget. Once P1 frees ~1.1 GB via Cohere Nano, `Heavy` gains more room for a stronger translator.

| Tier    | Candidate                                                          | Size (`q4f16`) | Waiting On                                                                                                                               |
| ------- | ------------------------------------------------------------------ | -------------: | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `Heavy` | Next-gen 3B–4B / small-MoE ONNX (`Qwen3.5` / `Gemma 4` successors) |      ~2–3.5 GB | New compatible ONNX export that passes the **96-item** anti-hallucination and glossary suite (`Gemma 4 E4B` failed Ps 23:2-3 expansion). |
| `Light` | Chrome Built-in Translator API                                     |           0 MB | Chrome KO↔EN pack quality improvements (still offers no custom glossary or sermon-context steering).                                     |

- **Potential rollout:** Benchmark candidates against `Qwen3-4B` (~2.89 GB) and `HY-MT1.5-1.8B` (~1.23 GB) on the 96-item suite plus blind cross-judging before changing defaults.

---

## Priority 3 — Optional: Custom LoRA Fine-Tuning (`Qwen3-4B`)

**Status:** Deferred — unnecessary while the booth runs a 24 GB+ Mac (`Gemma 4 26B-A4B` already hits **100.0% unseen Holdout** and **99.6% glossary** at **~0.50 s/line**). Revisit only if 8–16 GB Local Server laptops or Browser `Heavy` need closer-to-`Gemma 4` KO→EN quality.

- **Signal from v3 benchmarks:** `Qwen3-4B` hits **100% EN→KO**, but trails `Gemma 4 26B-A4B` on KO→EN Holdout (**56.2 vs. 73.2 `chrF++`**, **91.0% vs. 100.0% pass**, **4.39/4.49 vs. 4.93/4.96 judge avg**). `Q6_K` and `Q8_0` repeated the same `church-title` (`0%`), `pro-drop` (`83%`), and `stt-noise` (`86%`) errors — confirming 4B capacity limits rather than quantization loss.
- **Waiting on:** Decision to prioritize 8–16 GB laptops + collecting **500–2,000+ KO→EN** (and light EN→KO) sermon pairs formatted to match live prompts (1-line context + matched glossary), strictly disjoint from the 96-item eval suite.
- **Potential rollout:**
  1. Train locally on M5 Pro via `uv` + `mlx-lm` (~10–30 min, no cloud GPU).
  2. Convert to a GGUF LoRA (~20–100 MB) and serve via `llama-server --lora adapter.gguf` in [local-ai.ts](../scripts/local-ai.ts) (~1–3% overhead, easy to revert).
  3. Validate on the locked 96-item suite (`--suite all --runs 3`) plus blind cross-judging with zero EN→KO regression.
  - _Browser caveat:_ `--lora` only works in Local Server mode. Browser WebGPU requires merging weights, re-exporting to ONNX (`q4f16`), and hosting a ~2.9 GB model on Hugging Face.

---

## Priority 4 — Hardware-Gated: Mac Studio Local Server Upgrades

**Waiting on:** Upgrading the AV booth from **M5 Pro (24 GB, 307 GB/s)** to a Mac Studio. Browser mode stays capped by Chromium/WebGPU regardless of host RAM, so this applies only to **Local Server** mode.

| Hardware                        | Unified Memory | Bandwidth    | vs. M5 Pro |
| ------------------------------- | -------------- | ------------ | ---------- |
| **M5 Pro** _(current baseline)_ | 24 GB          | 307 GB/s     | 1.0×       |
| **Mac Studio M4 Max / M5 Max**  | 36–128 GB      | 460–614 GB/s | ~1.5–2.0×  |
| **Mac Studio M3 Ultra**         | 96–512 GB      | 819 GB/s     | ~2.7×      |
| **Mac Studio M5 Ultra**         | 96–512 GB      | 1,200 GB/s   | ~3.9×      |

### Potential Rollout by Machine Tier

Because `Gemma 4 26B-A4B` (`UD-IQ4_XS`) already achieves **100.0% Holdout / 97.9% Dev** at **~0.50 s/line** and `Cohere Transcribe 2.0` (`Q8_0`) hits **~0.21 s/line** with `0.00%` harsh/organ KO CER, upgrades focus on removing 4-bit quantization loss and unlocking optional larger models:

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

## Evaluated & Ruled Out

- **`whisper-large-v3-ONNX` in Browser:** ~1.88 GB with a 32-layer decoder (~2× slower than Turbo in WebGPU) for only a modest KO gain (`3.96%` vs `4.53%` Sermon KO locally).
- **`TranslateGemma 3 27B`:** Single-segment design does not use sermon topic, 1-line context, Korean pro-drop recovery, or STT typo repair, and dense 27B is slower than MoE.
- **`Qwen3-ASR 1.7B`:** Degraded on harsh sanctuary clips (`8.86%` KO, `16.67%` EN noisy) and emitted `嗯。` on silence in `v3`.
- **Korean-only Whisper fine-tunes:** Hurt English accuracy in bidirectional `KO ↔ EN` services.
- **Custom / non-commercial Korean 30B+ models (`Kanana-2 30B-A3B`, `EXAONE 4.0 32B`, `Solar Pro 2 31B`):** Strong Korean fluency, but licensing restrictions keep them out of default presets.
