# High-End Local Hardware Roadmap (Mac Studio)

Investigation notes on how local model selection changes if the AV booth upgrades from the current **Apple M5 Pro (24 GB, 307 GB/s)** benchmark baseline ([benchmark.md](./benchmark.md)) to a **Mac Studio**.

> **Scope note:** These upgrades apply to **Local Server** mode ([architecture.md](./architecture.md)). **Browser (WebGPU)** mode keeps the same practical ceiling (`Heavy` / `Whisper Turbo` + `Qwen3-4B`) regardless of host RAM because of Chromium/WebGPU buffer and tab memory limits.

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

In [benchmark.md](./benchmark.md), **`cohere-transcribe-2.0` (`Q8_0`)** already wins on M5 Pro at **211 ms mean** (`31.9×` RTF), **1.09% noisy sanctuary KO CER**, **1.13% real KO CER**, and **3/3 silence clean**—so a Mac Studio does **not** need a different default STT model, though it unlocks one practical upgrade:

1. **Keep `cohere-transcribe-2.0` (`Q8_0`) as the default:** Runs even faster (~100–150 ms) on Mac Studio with zero memory pressure alongside larger LLMs. Optionally test `F16` via `STT_REPO` + `bun run eval-stt` to verify whether `Q8_0` leaves any quality on the table.
2. **Full `whisper-large-v3` becomes live-fast for custom-glossary prompting:** On M5 Pro, `STT_PRESET=whisper-large-v3` (`q5_0` + Silero VAD) achieved the lowest prompt-steerable KO sermon CER (**0.88%**, **70/70** terms) and tied-best real EN WER (**3.16%**), but was ~2× slower than Turbo (**593 ms** mean, **909 ms** p95). On a Mac Studio, full 32-layer `whisper-large-v3` (`q5_0` or `q8_0` + VAD) drops into the **~200–350 ms** live range, making it a strong drop-in choice when a church needs prompt biasing for unusual local names.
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

# STT (70-clip suite)
bun run eval-stt --preset cohere-transcribe-2.0 --out /tmp/eval-stt-cohere2.json
bun run eval-stt --preset whisper-large-v3 --out /tmp/eval-stt-whisper-v3.json
bun run eval-stt --compare /tmp/eval-stt-cohere2.json /tmp/eval-stt-whisper-v3.json
```

## Summary Recommendations

- **Mac Studio Max (36–128 GB):** Keep **`cohere-transcribe-2.0` (`Q8_0`)** for STT (or use **`whisper-large-v3`** if prompt-steered custom names are needed), and upgrade **`Gemma 4 26B-A4B`** from `UD-IQ4_XS` → **`Q8_0`** for an immediate quality and speed gain.
- **Mac Studio Ultra (128–512 GB):** Same STT setup, plus A/B benchmark **`Gemma 4 31B` (`UD-Q4_K_XL` / `Q8_0`)** and **`Qwen3.5-122B-A10B` (`UD-Q4_K_XL`)** against `Gemma 4 26B-A4B Q8_0` to pick the best live quality/latency winner.
