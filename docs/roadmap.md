# High-End Local Hardware Roadmap (Mac Studio)

Investigation notes on how local model selection changes if the AV booth upgrades from the current **Apple M5 Pro (24 GB, 307 GB/s)** benchmark baseline ([benchmark.md](./benchmark.md)) to a **Mac Studio**.

> **Scope note:** Sections 1–4 apply to **Local Server** mode ([architecture.md](./architecture.md)). **Browser (WebGPU)** mode keeps the same hardware ceiling (`Heavy` / `Whisper Turbo` + `Qwen3-4B`) regardless of host RAM because of Chromium/WebGPU buffer and tab memory limits; see [Section 5](#5-future-browser-webgpu-upgrades-to-watch) for upcoming browser model upgrades that fit inside that budget.

## Hardware Envelope Comparison

The current Local Server defaults (`cohere-transcribe-2.0` `Q8_0` + `gemma4-26b-a4b` `UD-IQ4_XS`) use ~17.3 GB combined RAM (~0.21 s STT + ~0.58 s translation per line on M5 Pro). Live sermon translation outputs ~25–35 tokens per utterance and needs **< 0.8–1.0 s/line** so captions and congregant phone TTS stay responsive. Local decode speed scales primarily with unified memory bandwidth:

| Hardware                                  | Unified Memory | Memory Bandwidth | Bandwidth vs. M5 Pro |
| ----------------------------------------- | -------------- | ---------------- | -------------------- |
| **M5 Pro** _(current benchmark baseline)_ | 24 GB          | 307 GB/s         | 1.0×                 |
| **Mac Studio M4 Max / M5 Max**            | 36–128 GB      | 460–614 GB/s     | ~1.5–2.0×            |
| **Mac Studio M3 Ultra**                   | 96–512 GB      | 819 GB/s         | ~2.7×                |
| **Mac Studio M5 Ultra**                   | 96–512 GB      | 1,200 GB/s       | ~3.9×                |

## 1. Translation LLM Upgrade Path (Primary Mac Studio Win)

Because `Gemma 4 26B-A4B` (`UD-IQ4_XS`) already reaches **65/65 (100%)** on the sermon glossary eval at ~0.58 s/line, upgrading focuses first on **removing 4-bit quantization loss**, then **moving to denser or larger MoE models where bandwidth keeps latency sub-second**.

| Mac Studio Tier                   | Recommended Candidate                                           | Quant / RAM                                                                                                   | Est. Live Latency\*                   | Notes                                                                                                |
| --------------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| **Any Mac Studio (36–64 GB Max)** | **`Gemma 4 26B-A4B`** _(quant upgrade)_                         | `Q8_0` (~27 GB) or `UD-Q6_K_XL` (~23 GB)                                                                      | **~0.35–0.55 s/line** _(65–95 tok/s)_ | Immediate quality + speed win; removes the 24 GB `UD-IQ4_XS` squeeze while staying Apache-2.0.       |
| **64–128 GB Max**                 | **`Gemma 4 31B` (Dense)** _(if prioritizing nuance over speed)_ | `UD-Q4_K_XL` (~19 GB)                                                                                         | **~1.1–1.5 s/line** _(22–28 tok/s)_   | Stronger Korean honorifics and theological prose than 26B-A4B, but borderline slow on Max bandwidth. |
| **96–512 GB Ultra (M3/M5)**       | **`Gemma 4 31B` (Dense)** or **`Qwen3.5-122B-A10B` (MoE)**      | `31B`: `UD-Q4_K_XL` (~19 GB) / `Q8_0` (~33 GB on M5 Ultra)<br>`122B-A10B`: `UD-Q4_K_XL` (~77 GB; 128 GB+ RAM) | **~0.6–1.0 s/line** _(32–55 tok/s)_   | Ultra bandwidth makes dense 31B live-fast and unlocks 122B-class MoE (10B active) under 1 s/line.    |

_\*Bandwidth-based estimates for `llama.cpp` Metal; validate on target hardware with `bun run eval-translation`._

### Other Candidates Considered

- **`Qwen3.5-122B-A10B` (Apache-2.0):** Strongest large-MoE candidate on 128 GB+ machines (10B active keeps decode fast), and the pipeline already sends `enable_thinking: false`. Must be A/B tested against Gemma 4 on the 23-item eval suite for hallucination discipline and natural pastoral English.
- **`Qwen3.5-35B-A3B` (Apache-2.0, `Q8_0` ~37 GB):** Fits 64 GB+ and runs very fast (~90–130+ tok/s), worth benchmarking against `Gemma 4 26B-A4B Q8_0`, though Gemma 4 generally leads on natural non-English prose.
- **`TranslateGemma 3 27B` (Gemma Terms):** Not recommended over Gemma 4 despite fitting on Mac Studio. Like the 12B variant in [benchmark.md](./benchmark.md), it is tuned for strict single-segment translation rather than sermon topic, 2-line context, Korean pro-drop recovery, and STT typo repair, and dense 27B is slower than MoE.
- **Korean-specialized 30B+ models (`Kanana-2 30B-A3B`, `EXAONE 4.0 32B`, `Solar Pro 2 31B`):** `Kanana-2 30B-A3B` (MoE, 3B active, Korean-optimized tokenizer) is compelling for `EN → KO` pastoral fluency and low latency, and `EXAONE 4.0` / `Solar Pro 2` excel at Korean nuance, but all carry custom or non-commercial licensing restrictions (same reason `EXAONE 3.5` and `Kanana 1.5` were removed from presets). Only consider for strictly internal non-commercial booth use.

## 2. Speech-to-Text (STT) on Mac Studio

In [benchmark.md](./benchmark.md), **`cohere-transcribe-2.0` (`Q8_0`)** already wins on M5 Pro at **209–243 ms mean** (`26.7–31.0×` RTF), **2.30% / 0.00% / 0.00% noisy sanctuary KO CER** (moderate/harsh/organ), **1.48% real KO CER**, and **8/8 silence clean**—so a Mac Studio does **not** need a different default STT model, though it unlocks one practical upgrade:

1. **Keep `cohere-transcribe-2.0` (`Q8_0`) as the default:** Runs even faster (~100–150 ms) on Mac Studio with zero memory pressure alongside larger LLMs. In the expanded 207-clip benchmark on M5 Pro, `BF16` matched `Q8_0` identically on accuracy (`0.00%` harsh/organ KO, `1.48%` real KO) while running slightly slower (`219` vs `209 ms`), so `Q8_0` stays optimal.
2. **Full `whisper-large-v3` becomes live-fast for custom-glossary prompting:** On M5 Pro, `STT_PRESET=whisper-large-v3` (`q5_0` + Silero VAD) achieved the lowest prompt-steerable KO sermon CER (**3.96%**, **14/14** custom terms, **8/8** short keep) and tied-best noisy EN WER (**1.62%**), but was ~1.8× slower than Turbo (**592 ms** mean, **935 ms** p95). On a Mac Studio, full 32-layer `whisper-large-v3` (`q5_0` or `q8_0` + VAD) drops into the **~200–350 ms** live range, making it a strong drop-in choice when a church needs prompt biasing for unusual local names.
3. **Why `Qwen3-ASR 1.7B` is not an upgrade here:** Already benchmarked in [benchmark.md](./benchmark.md) — strong on clean clips (`1.03%` sermon KO CER), but degraded to **`4.35%` on noisy sanctuary audio** (4× worse than `cohere-transcribe-2.0`) and emitted `嗯。` on silence.
4. **Avoid Korean-only Whisper fine-tunes** (e.g., `whisper-large-v3-turbo-ko`) if the booth uses bidirectional `KO ↔ EN`, as Korean-only fine-tuning degrades English recognition.

## 3. Runtime & Pipeline Tuning

- **Unquantized KV cache:** On 64 GB+ unified memory, switch `llama-server` KV cache from `q8_0` to `f16` (`--cache-type-k f16 --cache-type-v f16`) with negligible RAM impact.
- **Parallel STT + LLM headroom:** 32–80 GPU cores and 64–512 GB RAM eliminate contention between the STT and LLM servers during live streaming.
- **Optional MLX serving stack:** `mlx-lm` / `vllm-mlx` typically delivers ~15–25% higher tok/s than `llama.cpp` on Apple Silicon for MoE models (`Gemma 4 26B-A4B`, `Qwen3.5-122B-A10B`) behind the same OpenAI-compatible HTTP endpoints.

## 4. Benchmarking on New Hardware

`scripts/local-ai.ts` already supports overriding models via environment variables with no code changes:

```bash
# 1. Default Cohere Transcribe 2.0 + Gemma 4 26B-A4B at Q8_0 (Max or Ultra)
LLM_REPO=unsloth/gemma-4-26B-A4B-it-GGUF:Q8_0 bun run local-ai

# 2. Full Whisper Large v3 (prompt-steerable STT) + Gemma 4 26B-A4B Q8_0
STT_PRESET=whisper-large-v3 \
LLM_REPO=unsloth/gemma-4-26B-A4B-it-GGUF:Q8_0 \
bun run local-ai

# 3. Gemma 4 31B Dense (64 GB+ Max / Ultra)
LLM_REPO=unsloth/gemma-4-31B-it-GGUF:UD-Q4_K_XL bun run local-ai

# 4. Qwen3.5-122B-A10B MoE (128 GB+ Ultra recommended)
LLM_REPO=unsloth/Qwen3.5-122B-A10B-GGUF:UD-Q4_K_XL bun run local-ai
```

Run the benchmark suites against each candidate and compare side-by-side:

```bash
# Translation (23-item sermon suite)
bun run eval-translation --preset gemma4-26b-q8 --out /tmp/eval-gemma4-26b-q8.json --show-all
bun run eval-translation --preset gemma4-31b-q4 --out /tmp/eval-gemma4-31b-q4.json --show-all
bun run eval-translation --preset qwen35-122b-q4 --out /tmp/eval-qwen35-122b-q4.json --show-all
bun run eval-translation --compare /tmp/eval-gemma4-26b-q8.json /tmp/eval-gemma4-31b-q4.json /tmp/eval-qwen35-122b-q4.json

# STT (207-clip suite)
bun run eval-stt --preset cohere-transcribe-2.0 --out /tmp/eval-stt-cohere2.json
bun run eval-stt --preset whisper-large-v3 --out /tmp/eval-stt-whisper-v3.json
bun run eval-stt --compare /tmp/eval-stt-cohere2.json /tmp/eval-stt-whisper-v3.json
```

## 5. Future Browser (WebGPU) Upgrades to Watch

Browser mode is constrained by Chromium/WebGPU buffer limits and first-load download size rather than host RAM, so upgrades come from **higher efficiency per gigabyte** rather than larger models. Today's recommended browser stack stays **`onnx-community/whisper-large-v3-turbo`** (~1.47 GB, now using the 180-char v2 prompt and UTF-8-safe trimming) + **`Heavy` (`Qwen3-4B`, ~2.89 GB)**.

| Area                      | Candidate                                                                                                                                | Size (`q4f16`) | Why Watch                                                                                                                                                                                                      | Current Blocker                                                                                                                  |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | -------------: | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| **STT (Fast / Default)**  | [`onnx-community/cohere-transcribe-2.0-nano-ONNX`](https://huggingface.co/onnx-community/cohere-transcribe-2.0-nano-ONNX) _(Apache-2.0)_ |    **~371 MB** | **4× smaller download** than Whisper Turbo (~1.47 GB), freeing ~1.1 GB of browser VRAM; `cohere_asr` v1 (`03-2026-ONNX`) already ran **3.4× faster** than Whisper Turbo on Edge WebGPU (`209 ms` vs `686 ms`). | Requires `cohere_asr_v2` in `@huggingface/transformers` (not yet in `4.3.2`; `4.4.0-next.1` is on `next`).                       |
| **STT (Noisy Sanctuary)** | [`onnx-community/cohere-transcribe-2.0-ONNX`](https://huggingface.co/onnx-community/cohere-transcribe-2.0-ONNX) _(Apache-2.0)_           |   **~1.61 GB** | Similar size to Whisper Turbo with **0.00% harsh/organ sanctuary KO CER** (vs `8.86%`/`1.61%` on WebGPU Whisper Turbo) and **8/8** raw silence cleanliness.                                                    | Same `cohere_asr_v2` + WebGPU validation blocker as Nano; also ignores `prompt` (keep Whisper if custom-name biasing is needed). |
| **Translation (`Heavy`)** | Next-gen 3B–4B / small-MoE ONNX (`Qwen3.5`, `Gemma 4` successors)                                                                        |      ~2–3.5 GB | Pairing a ~371 MB Cohere Nano STT with a ~3.5 GB translator keeps total browser memory under ~4 GB while raising KO↔EN nuance closer to `Gemma 4 26B-A4B`.                                                     | Must pass the 23-item sermon anti-hallucination check (`Gemma 4 E4B` was excluded for still expanding Ps 23:2-3).                |
| **Translation (`Light`)** | Chrome Built-in Translator API                                                                                                           |           0 MB | Zero-download instant translation for older booth laptops; monitor Chrome KO↔EN pack quality improvements.                                                                                                     | No custom glossary or sermon-context steering.                                                                                   |

- **Not worth moving to Browser WebGPU:** `onnx-community/whisper-large-v3-ONNX` (~1.88 GB) uses a 32-layer decoder that is ~2× slower per token than Turbo's 4-layer decoder in WebGPU, hurting live caption responsiveness for a minor KO CER gain (`0.88%` vs `1.33%`).

### Verified WebGPU Speed Signal: Cohere Transcribe (`cohere_asr` → `cohere_asr_v2`)

Direct Microsoft Edge WebGPU benchmarking (`bun run eval-stt-webgpu`, Apple M5 Pro, `shader-f16=true`, 64-clip `fast` suite) confirmed that the Conformer-based Cohere ASR architecture runs **3.4× faster** than Whisper Large v3 Turbo in the browser:

- **`onnx-community/cohere-transcribe-03-2026-ONNX` (`q4f16`, v1 weights, ~1.54 GB):** **209 ms mean** (`183 ms` p50, `354 ms` p95, `27.6×` RTF) vs. **686 ms mean** (`881 ms` p95, `8.4×` RTF) for tuned `whisper-large-v3-turbo` (`fp16`+`q4f16`) — plus **`0.00%`** noisy EN WER and **`3.08%`** real EN WER.
- **Why v1 stayed out of production:** Its older Korean weights trailed Whisper Turbo (`5.56%` vs `2.78%` sermon KO, `7.84%/10.13%` vs `3.27%/8.86%` moderate/harsh KO, `1.84%` vs `0.00%` real KO).
- **Migration trigger (`@huggingface/transformers@4.4.0` stable):** Once `4.4.0` graduates from `4.4.0-next.1` with `cohere_asr_v2` support, benchmark `onnx-community/cohere-transcribe-2.0-nano-ONNX` (~371 MB, 4× smaller download) and `onnx-community/cohere-transcribe-2.0-ONNX` (~1.61 GB, `0.00%` harsh/organ KO locally) with `bun run eval-stt-webgpu --profile full` (remembering to pass `max_new_tokens: 256` to avoid the short default generation cap) and switch the Browser WebGPU default if v2 matches its local Korean accuracy inside that ~100–250 ms latency envelope. Note that Cohere ignores Whisper-style `prompt` biasing, so keep Whisper available if custom-name prompting is needed.

## 6. Optional Future Work: Custom LoRA Fine-Tuning (`Qwen3-4B`)

_Deferred for now — revisit only if 8–16 GB laptops or Browser WebGPU need closer-to-`Gemma 4` accuracy._

In the 96-item benchmark ([benchmark.md](./benchmark.md)), **`Qwen3-4B`** (`Q4_K_M`, ~0.35 s cool / ~0.41 s sustained) reached **100% on EN→KO** but trailed **`Gemma 4 26B-A4B`** on unseen KO→EN Holdout (**56.2 vs. 73.2 `chrF++`**, **91.0% vs. 100.0% pass**, **4.39/4.49 vs. 4.93/4.96 judge avg**), with `Q6_K`/`Q8_0` hitting the same `church-title` (`0%`), `pro-drop` (`83%`), and `stt-noise` (`86%`) errors. Because those are 4B capacity limits rather than quantization loss, a tiny **LoRA adapter** (~20–100 MB) could close much of the gap without replacing base weights:

1. **Dataset (most of the effort):** Collect **500–2,000+ KO→EN (plus light EN→KO) sermon pairs** formatted to match live prompts (system rules, 1-line context, matched glossary), targeting church titles (`Elder`, `Deacon`, `Deaconess`, `Evangelist`), omitted subjects, STT typos, and pastoral phrasing — kept strictly disjoint from the 96-item eval suite. Sources: church transcripts, public-domain parallel texts, or `Gemma 4` / frontier-distilled synthetic pairs spot-checked by a human.
2. **Training & serving:** Train locally on Apple Silicon (M5 Pro 24 GB) via `uv` + `mlx-lm` (~10–30 min, no cloud GPU), convert to GGUF LoRA, and pass `llama-server --lora adapter.gguf` in [local-ai.ts](../scripts/local-ai.ts) (~1–3% latency overhead, easy to revert).
3. **Browser WebGPU caveat:** `--lora` only works directly in Local Server mode; using it in Browser mode requires merging weights, re-exporting/re-quantizing to ONNX (`q4f16`), and hosting a ~2.9 GB model on Hugging Face.
4. **Validation gate:** Benchmark against base `Qwen3-4B` on the locked 96-item suite (`bun run eval-translation --suite all --runs 3`) plus blind cross-judging to confirm KO→EN gains without regressing EN→KO (`100%`) or introducing hallucinations.

- **When to pursue vs. skip:** Worth doing if 8–16 GB Local Server laptops or custom-hosted WebGPU quality become a priority; unnecessary while the primary booth is a 24 GB+ Mac where `Gemma 4 26B-A4B` already scores **100% on unseen Holdout at ~0.50 s/line** out of the box.

## Summary Recommendations

- **Mac Studio Max (36–128 GB):** Keep **`cohere-transcribe-2.0` (`Q8_0`)** for STT (or use **`whisper-large-v3`** if prompt-steered custom names are needed), and upgrade **`Gemma 4 26B-A4B`** from `UD-IQ4_XS` → **`Q8_0`** for an immediate quality and speed gain.
- **Mac Studio Ultra (128–512 GB):** Same STT setup, plus A/B benchmark **`Gemma 4 31B` (`UD-Q4_K_XL` / `Q8_0`)** and **`Qwen3.5-122B-A10B` (`UD-Q4_K_XL`)** against `Gemma 4 26B-A4B Q8_0` to pick the best live quality/latency winner.
- **Browser (WebGPU):** Stay on **`Whisper Turbo` + `Qwen3-4B` (`Heavy`)** for now; adopt **`Cohere Transcribe 2.0 Nano` ONNX (~371 MB)** as soon as `@huggingface/transformers` adds validated `cohere_asr_v2` WebGPU support.
