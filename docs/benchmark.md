# KO↔EN Speech-to-Text & Translation Benchmarks

Live benchmarks measured on an **Apple M5 Pro (24 GB unified memory)** with `llama-server 1.2.0` (`b13368`, Metal Flash Attention `-fa on`, `-np 1`), `whisper-server 1.9.6` (Metal), and **Microsoft Edge WebGPU** (`shader-f16=true`).

> See also: [README](../README.md) · [Architecture](./architecture.md) · [Roadmap](./roadmap.md)

## Quick Comparison Matrix

Pick a setup based on your booth computer and setup preference:

| Setup                                  | Preset (STT + Translation)                                 | Speed (per line)            | Quality   | RAM / Download | Best For                                                   |
| -------------------------------------- | ---------------------------------------------------------- | --------------------------- | --------- | -------------- | ---------------------------------------------------------- |
| **Local Server (Default)**             | `cohere-transcribe-2.0` + `gemma4-26b-a4b`                 | **~0.21 s + ~0.50 s**       | Best      | ~17.3 GB RAM   | 24 GB Apple Silicon Mac — noisy sanctuaries & sermon KO↔EN |
| **Local Server (Fast / 8–16 GB)**      | `cohere-transcribe-2.0-nano` + `qwen3-4b`                  | **~0.08 s + ~0.35–0.41 s**¹ | Very good | ~4.0 GB RAM    | 8–16 GB laptops or lowest end-to-end latency               |
| **Local Server (Custom-Glossary STT)** | `whisper-large-v3-turbo` (`q8_0` + VAD) + `gemma4-26b-a4b` | **~0.32 s + ~0.50 s**       | Very good | ~15.9 GB RAM   | Churches needing prompt biasing for unusual local names    |
| **Browser WebGPU (Default)**           | `Whisper Turbo` + `Qwen3-4B`                               | **~0.69 s + ~1.14 s**       | Very good | ~4.19 GB cache | Zero server setup with topic, glossary & 1-line context    |

_Browser totals include `onnx-community/whisper-large-v3-turbo` (~1.47 GB) + `onnx-community/Qwen3-4B-Instruct-2507-ONNX` (~2.89 GB), measured at **4,193 MB** (~4.09 GiB) cached in Edge on M5 Pro. ¹ `Qwen3-4B` Local Server ran `349 ms` cool / `410 ms` sustained._

## Test Suites

- **STT (`bun run eval-stt`):** 207 deterministic 16 kHz clips (1,342 s / 22.4 min; 64-clip `--profile fast` subset) — **46 sermon lines** (30 KO + 16 EN, rare Bible books, custom church/pastor names, liturgy, code-switching, ±rate prosody), **36 sanctuary acoustics clips** (Moderate `14 dB / 0.9 s RT60`, Harsh `7 dB / 1.4 s RT60 / −12 dB distant`, Organ pad `~10 dB SIR`), **101 real human clips** (45 `zeroth-korean`, 20 `KSS`, 14 `LibriSpeech clean`, 12 `LibriSpeech other`, 10 `People's Speech`), **16 edge cases** (8 silence/HVAC/organ/thump traps + 8 short lines), and **8 long-form clauses** (`10.7–24.6 s`). Also supports streaming (`eval-stt-pipeline`), concurrent LLM contention (`--with-llm`), `--custom-dir`, and Edge WebGPU (`eval-stt-webgpu`).
- **Translation (`bun run eval-translation`):** 96 items across 6 multi-sermon arcs — **48 Dev** (23 Ephesians 2 + 15 KO→EN edge cases + 10 EN→KO Romans 8) and **48 unseen Holdout** (20 KO→EN Acts 1 + 12 cold/no-context KO→EN + 16 EN→KO Philippians 4), scored with deterministic checks, `chrF++`, server timings, and blind LLM-as-a-Judge rubrics.

> **Why raw KO CER rose in `v3` (`1.18% → 3.58%`):** The expanded suite counts written-out numbers (`여덟 장` vs `8장`), Koreanized code-switching (`그레이스` vs `grace`), and rare proper names. `Real EN` includes spontaneous `People's Speech` clips where models keep fillers (`uh`, `you know`) stripped from references.

---

## Speech-to-Text (STT) Results (`v3`)

### Local Server (`full`, 207 Clips)

| Model / Quant                                          | Engine         | Size     | Mean (p95)               | RTFx           |   Serm KO |   Serm EN |       Terms (Rare·Cust·CS)        |      Noisy Mod/Harsh/Org/EN       |      Real KO (Z/K)      |        Real EN (C/O/P)        |    Long KO/EN     | Silence (R→A) |  Short  | License    |
| ------------------------------------------------------ | -------------- | -------- | ------------------------ | -------------- | --------: | --------: | :-------------------------------: | :-------------------------------: | :---------------------: | :---------------------------: | :---------------: | :-----------: | :-----: | ---------- |
| **`Cohere Transcribe 2.0` (`Q8_0`, Default)** _(v3)_   | `llama-server` | ~2.15 GB | **209–243 ms** (434–517) | **26.7–31.0×** | **3.58%** |     3.05% |   **140/146** (34/35·13/14·3/6)   | **2.30% / 0.00% / 0.00%** / 3.78% | **1.48%** (1.72%/0.00%) |  6.42% (3.26%/1.94%/17.70%)   | **0.21%** / 2.22% | **8/8 → 8/8** |   7/8   | Apache-2.0 |
| **`Cohere Transcribe 2.0 Nano` (`Q8_0`, Fast)**        | `llama-server` | ~451 MB  | **81 ms** (141 ms)       | **79.8×**      |     4.53% |     3.05% |     139/146 (32/35·13/14·3/6)     |   4.35% / 3.43% / 1.67% / 4.32%   | **1.28%** (1.49%/0.00%) |  6.64% (3.80%/1.94%/17.70%)   | **0.21%** / 2.96% |   6/8 → 6/8   |   6/8   | Apache-2.0 |
| **`Whisper Large v3 Turbo` (`q8_0` + VAD)** _(v3)_     | `whisper-srv`  | ~874 MB  | **323 ms** (421 ms)      | 20.0×          |     4.53% | **2.29%** | **140/146** (32/35·**14/14**·3/6) | 3.32% / 3.43% / 3.33% / **1.62%** |   2.41% (2.81%/0.00%)   | **4.87%** (4.35%/1.94%/9.73%) | 1.66% / **0.00%** | **8/8 → 8/8** |   7/8   | MIT        |
| **`Whisper Large v3` (`q5_0` + VAD)** _(v3)_           | `whisper-srv`  | ~1.08 GB | 592 ms (935 ms)          | 10.9×          |     3.96% | **2.29%** |   139/146 (31/35·**14/14**·3/6)   | 3.07% / 3.43% / 2.50% / **1.62%** |   1.77% (2.07%/0.00%)   |  6.86% (3.80%/3.23%/16.81%)   | 0.62% / **0.00%** | **8/8 → 8/8** | **8/8** | MIT        |
| `Cohere Transcribe 2.0` (`BF16`, _quant sweep_)        | `llama-server` | ~4.0 GB  | 219 ms (457 ms)          | 29.6×          |     3.77% |     3.05% |     138/146 (33/35·13/14·3/6)     |   2.56% / 0.00% / 0.00% / 3.78%   |   1.48% (1.72%/0.00%)   |  6.42% (3.26%/1.94%/17.70%)   |   0.21% / 2.22%   |   8/8 → 8/8   |   7/8   | Apache-2.0 |
| `Cohere Transcribe 2.0` (`Q4_K_M`, _quant sweep_)      | `llama-server` | ~2.09 GB | 232 ms (471 ms)          | 28.0×          |     3.77% |     3.05% |     138/146 (33/35·13/14·3/6)     |   2.56% / 0.00% / 0.00% / 3.78%   |   1.33% (1.55%/0.00%)   |  6.42% (3.26%/1.94%/17.70%)   |   0.21% / 2.22%   |   8/8 → 8/8   |   7/8   | Apache-2.0 |
| `Cohere Transcribe 2.0 Nano` (`BF16`, _quant sweep_)   | `llama-server` | ~846 MB  | 87 ms (159 ms)           | 74.1×          |     4.53% |     3.44% |     138/146 (32/35·13/14·3/6)     |   4.35% / 3.43% / 1.67% / 4.32%   | **1.23%** (1.44%/0.00%) |  6.64% (3.80%/1.94%/17.70%)   |   0.21% / 2.96%   |   6/8 → 6/8   |   6/8   | Apache-2.0 |
| `Cohere Transcribe 2.0 Nano` (`Q4_K_M`, _quant sweep_) | `llama-server` | ~418 MB  | 82 ms (142 ms)           | 78.6×          |     4.91% |     3.44% |     138/146 (32/35·13/14·3/6)     |   4.35% / 3.43% / 1.67% / 4.32%   |   1.38% (1.61%/0.00%)   |  6.86% (4.35%/1.94%/17.70%)   |   0.21% / 2.96%   |   6/8 → 6/8   |   6/8   | Apache-2.0 |
| `Whisper Large v3 Turbo` (`q5_0` + VAD, _v2 base_)     | `whisper-srv`  | ~574 MB  | 339 ms (434 ms)          | 19.1×          |     4.72% |     3.44% |     135/146 (28/35·13/14·3/6)     |   4.09% / 3.43% / 3.33% / 2.70%   |   2.41% (2.81%/0.00%)   |  5.09% (4.35%/1.94%/10.62%)   |   2.08% / 0.74%   |   8/8 → 8/8   |   7/8   | MIT        |
| `Whisper Large v3 Turbo` (`q8_0` + VAD, _v2 base_)     | `whisper-srv`  | ~874 MB  | 327 ms (416 ms)          | 19.8×          |     5.09% |     3.44% |     133/146 (28/35·13/14·3/6)     |   3.84% / 3.43% / 3.75% / 2.16%   |   2.41% (2.81%/0.00%)   |   4.87% (4.35%/1.94%/9.73%)   |   1.87% / 0.74%   |   8/8 → 8/8   |   7/8   | MIT        |
| `Whisper Large v3` (`q5_0` + VAD, _v2 base_)           | `whisper-srv`  | ~1.08 GB | 595 ms (948 ms)          | 10.9×          |     4.15% |     2.67% |     137/146 (30/35·13/14·3/6)     |   3.07% / 3.43% / 2.50% / 3.78%   |   1.77% (2.07%/0.00%)   |  6.86% (3.80%/3.23%/16.81%)   |   0.62% / 1.48%   |   8/8 → 8/8   |   8/8   | MIT        |

_Top presets hit **100%** sentence-ending punctuation and **0 / 101** post-correction false positives on real human speech (`3` fixes on Cohere 2.0, `8` on Whisper Turbo, `1` on Whisper Large v3). Under concurrent LLM decode (`Gemma 4 26B-A4B` on `:8080`), `Cohere Transcribe 2.0 Q8_0` ran **249 ms** fast mean / **297 ms** simultaneous (**+15 ms** delta vs. idle)._

### Rejected Local Models & Flag Sweeps (`--profile fast`, 64 Clips)

| Candidate / Flag                                     | Engine         | Mean (p95)       | Why Rejected                                                                                                       |
| ---------------------------------------------------- | -------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------ |
| `Qwen3-ASR 1.7B` (`Q8_0`, `--temp 0`)                | `llama-server` | 281 ms (582 ms)  | Weak on harsh sanctuary (`8.86%` KO, `16.67%` EN noisy), slower than Cohere 2.0; emitted `嗯。` on silence.        |
| `LFM3-Omni 2B` (`Q8_0`, `--temp 0`)                  | `llama-server` | 266 ms (538 ms)  | Poor Korean accuracy (`11.75%` sermon, `31.65%` harsh, `12.90%` organ, `11.98%` real KO); `1/4` silence clean.     |
| `VibeVoice-ASR` (`Q4_K_M`, `--temp 0`)               | `llama-server` | 1,100 ms (1,957) | Too slow (`3.35 s` max), emits JSON arrays, `48.85%` real KO CER, `0/4` raw silence clean.                         |
| `Voxtral-Mini-4B-Realtime-2602` (`Q4_K_M`)           | `llama-server` | —                | Returns `HTTP 501` on `/v1/audio/transcriptions` in `llama.cpp 1.2.0` (streaming-only).                            |
| `Whisper Turbo` (`q8_0`, `-ac 1024 / 768 / 512`)     | `whisper-srv`  | 156–220 ms       | `-ac 1024` misread `할렐루야!` → `하늘로야` and dropped a 24.6 s clip; `-ac 768/512` truncated >15 s.              |
| `Cohere 2.0` (`BF16`, `--normalize`)                 | `llama-server` | 229 ms (457 ms)  | Zero sanctuary gain (`0.00%` already) and regressed real KO (`행정병`→`행장병`, `해경`→`해영`, `주야`→`주의하라`). |
| `Cohere 2.0` (`BF16`, `--prompt-mode app` vs `none`) | `llama-server` | 226 vs 219 ms    | **0 diffs / 207 clips** — `llama-server` Cohere ignores `prompt`.                                                  |

### Browser WebGPU (Microsoft Edge, M5 Pro, `shader-f16=true`, 64-Clip `fast`)

| Model / Dtype                                              | Download |   Load | Mean (p95)       |      RTFx |   Serm KO |   Serm EN |    Terms (Rare·Cust·CS)     |    Noisy Mod/Harsh/Org/EN    |   Real KO |   Real EN | Silence (R→A) |  Short  | License    |
| ---------------------------------------------------------- | -------: | -----: | ---------------- | --------: | --------: | --------: | :-------------------------: | :--------------------------: | --------: | --------: | :-----------: | :-----: | ---------- |
| **`Whisper Turbo` (`fp16`+`q4f16`, Default)** _(v3 tuned)_ | ~1.47 GB | 30.2 s | **686 ms** (881) |      8.4× | **2.78%** |     4.03% | **66/68** (19/19·11/11·2/4) | 3.27%/8.86%/1.61%/**0.00%**  | **0.00%** |     4.62% |  0/4 → 2/4\*  | **3/3** | MIT        |
| `Whisper Turbo` (`fp16`+`q4f16`, _v2 base_)                | ~1.47 GB | 44.7 s | 707 ms (904)     |      8.2× |     3.42% |     4.03% |   63/68 (17/19·11/11·2/4)   |   3.27%/8.86%/3.23%/3.33%    | **0.00%** |     4.62% |  0/4 → 2/4\*  |   3/3   | MIT        |
| `Whisper Turbo` (`q4f16`+`q4f16`)                          |  ~564 MB | 12.6 s | 709 ms (906)     |      8.2× |     3.42% | **3.23%** |   63/68 (17/19·11/11·2/4)   |   3.92%/10.13%/3.23%/5.00%   |     0.46% |     4.62% |  0/4 → 2/4\*  |   3/3   | MIT        |
| `Whisper Turbo` (`fp16`+`fp16`)                            | ~1.62 GB | 33.7 s | 731 ms (982)     |      7.9× | **2.78%** |     4.03% |   64/68 (17/19·11/11·2/4)   |   3.27%/8.86%/1.61%/3.33%    | **0.00%** |     4.62% |  0/4 → 1/4\*  |   3/3   | MIT        |
| `Cohere Transcribe 03-2026` (`q4f16`, _v1 weights_)        | ~1.54 GB | 35.7 s | **209 ms** (354) | **27.6×** |     5.56% |     6.45% |   57/68 (17/19·8/11·2/4)    | 7.84%/10.13%/1.61%/**0.00%** |     1.84% | **3.08%** |  0/4 → 2/4\*  |   2/3   | Apache-2.0 |

_\*In live Browser mode, `vad.worker.ts` now loads real **Silero VAD**, blocking silence/organ/thump clips before Whisper. `lite-whisper-large-v3-turbo-*-ONNX` exports lack required `generation_config.json` token IDs and fail out of the box. Cohere v1 proved WebGPU `cohere_asr` runs **3.4× faster** than Whisper Turbo (**209 ms** vs **686 ms**) — see [Roadmap Priority 1](./roadmap.md#priority-1--next-up-faster-smaller-browser-stt-cohere-transcribe-20)._

### Continuous Streaming (`Silero VAD + VadChunker → Cohere 2.0 Q8_0`)

4 multi-sentence streams (including a 0.65 s pause, 0.95 s incomplete Korean clause split, 3.0 s organ interlude, and >16 s run-on passage):

| `silenceHangMs` (`pre=12, trail=5`) | `stream-ko-clean` | `stream-ko-noisy` | `stream-ko-runon` | `stream-en-sanctuary` | Spurious |  Avg Lag (VAD + STT) |
| ----------------------------------- | ----------------: | ----------------: | ----------------: | --------------------: | :------: | -------------------: |
| `900 ms` _(v2 default)_             |      0.00% (7 ch) |      0.00% (4 ch) |      0.53% (6 ch) |          5.17% (5 ch) |  **0**   |             1,027 ms |
| **`700 ms` _(v3 default)_**         |     **0.00%** (7) |     **0.00%** (4) |     **0.53%** (6) |         **5.17%** (5) |  **0**   | **855 ms (-172 ms)** |
| `650 ms`                            |         0.00% (7) |         0.00% (4) |         0.53% (6) |             5.17% (5) |  **0**   |     804 ms (-223 ms) |
| `550 ms`                            |         0.00% (7) |         0.00% (4) |         0.53% (6) |             5.17% (5) |  **0**   |     699 ms (-328 ms) |

### Key STT Fixes Shipped (`v3`)

- **Browser Silero VAD 404 fix (`vad.worker.ts`):** `onnx-community/silero-vad` has no `config.json`, so `AutoModel.from_pretrained` threw 404 and fell back to RMS energy. Switching to `PreTrainedModel` + `PretrainedConfig({ model_type: "custom" })` restores real neural VAD.
- **English Whisper prompt Hangul leak (`src/shared/ai.ts`):** Skipping raw Korean topic prose in `en` mode (mapping topic Bible books to English instead) lifted `wturbo-q8` (`3.44% → 2.29%` Sermon EN, `13/14 → 14/14` custom terms) and `webgpu-wturbo` (`28/32 → 31/32` noisy terms, `3.33% → 0.00%` noisy EN).
- **Conservative post-correction (`applyConservativeSttCorrections`):** Fixes church homophones (`보열→보혈`, `회계→회개` excluding financial cues, `교재→교제` excluding textbook cues) and unambiguous / topic-gated Bible book typos with **0 / 101** real-speech false positives.
- **Tighter VAD hang & cleanup:** `silenceHangMs` lowered `900 → 700 ms` (−172 ms lag, `0` spurious chunks); exact `"the end"` dropped in English mode (seen on organ audio); `localSttModel` default updated to `"cohere-transcribe-2.0"`.

---

## Translation Results (`v3`, 96 Items)

Suite: **48 Dev + 48 unseen Holdout** (**67 KO→EN, 29 EN→KO**). All tuned `v3` runs scored **24/24** on clause-completion checks, **100%** script clean (except `Qwen 3.5 9B` leaking Hanzi), and **100%** format clean.

> M5 Pro (24 GB) latency targets: **Default ≤ 600 ms mean / ≤ 1,000 ms p95**, **Fast ≤ 400 ms mean / ≤ 700 ms p95**.

### Tuned (`v3`, Multi-Run) vs. Baseline (`v2`, 1-Run)

`v3` uses `MAX_CONTEXT_SEGMENTS = 1`, `computeMaxTranslationTokens`, EN→KO reverse-swap fix, English plural/possessive glossary matching, tightened `하십시오체`/STT rules, and `--swa-full` for Gemma 4 / TranslateGemma (`-c 4096` for `sermon`, `q8_0` KV cache, `--cache-reuse 256`).

| Model / Quant                                         | Prompt   | Runs | Mean (v2 → v3)               | p50    | p95     | max     | Prefill       | Decode | Cache      | tok/s     | Dev chrF++ |  Dev Pass | HO chrF++ |    HO Pass |     Gloss |  Hall-Free |        Num |        Reg |
| ----------------------------------------------------- | -------- | ---: | ---------------------------- | ------ | ------- | ------- | ------------- | ------ | ---------- | --------- | ---------: | --------: | --------: | ---------: | --------: | ---------: | ---------: | ---------: |
| **`Gemma 4 26B-A4B`** (`UD-IQ4_XS`, 13.6 GB) _(Def.)_ | `sermon` |    3 | 594 → **497 ms** (-16%)      | 491 ms | **789** | 864 ms  | 204 → **110** | 385 ms | 52→**68%** | 59.0      |       72.7 | **97.9%** |  **73.2** | **100.0%** | **99.6%** | **100.0%** | **100.0%** | **100.0%** |
| **`Qwen3-4B`** (`Q4_K_M`, 2.50 GB) _(Fast)_           | `sermon` |    3 | 389 → **410 ms**¹ (349 cool) | 411 ms | **618** | 871 ms  | 110 → **98**  | 311 ms | 58→**68%** | 74.0¹     |       62.9 |     93.8% |      56.2 |      91.0% |     96.6% |      99.3% | **100.0%** | **100.0%** |
| `Qwen 3.5 9B` (`Q4_K_M`, _removed_)                   | `sermon` |    2 | 732 → 738 ms                 | 727 ms | 1082    | 2112 ms | 258 → 217     | 520 ms | 53→62%     | 42.6      |       64.9 |     87.5% |      64.4 |      89.6% |     93.2% |      99.0% | **100.0%** | **100.0%** |
| **`HY-MT1.5-1.8B`** (`Q4_K_M`, _benchmark-only_)      | `hymt`   |    3 | 202 → **199 ms**             | 194 ms | **321** | 446 ms  | 33 → **17**   | 181 ms | 19→**71%** | **142.3** |       56.4 |     70.8% |      53.1 |      68.8% |     85.8% |      97.9% | **100.0%** | **100.0%** |
| `TranslateGemma 3 4B` (`Q4_K_M`, _removed_)           | `tg`     |    3 | 468 → **370 ms** (-21%)      | 362 ms | **591** | 702 ms  | 154 → **51**  | 316 ms | 1→**73%**  | 73.6      |       53.9 |     73.6% |      54.2 |      84.0% |     91.9% | **100.0%** |      99.3% |      93.1% |
| `TranslateGemma 3 12B` (`i1-Q4_K_M`, _removed_)       | `tg`     |    2 | 1260 → **973 ms** (-23%)     | 972 ms | 1528    | 1993 ms | 507 → **176** | 791 ms | 1→**66%**  | 29.7      |       62.4 |     90.6% |      62.4 |      87.5% |     96.0% | **100.0%** |      99.0% | **100.0%** |
| `LFM2.5-24B-A2B` (`Q4_K_M`, _excluded_)               | `sermon` |    1 | 2198 ms _(budget=0)_         | 1759   | 3945    | 4188 ms | 303 ms        | 1893   | 28%        | 108.4     |       25.7 |     18.8% |      28.2 |      25.0% |     70.3% |      88.5% |      95.8% | **100.0%** |

¹ _`Qwen3-4B` (`Q4_K_M`) measured **349 ms / 544 ms p95 / 80.2 tok/s** on single-run `dev` before back-to-back 26B runs reduced sustained throughput. `Qwen3-4B v3` scored **87/87 (100%)** on EN→KO across all 3 runs; its misses were KO→EN (`church-title`, `pro-drop`, `stt-noise`). `LFM2.5-24B-A2B` ignored `--reasoning off` / `--reasoning-budget 0` and leaked reasoning text._

### Quantization Sweep (Top 2 Winners)

| Model / Quant               | Size     | Split / Runs | Mean ms | p50 ms |  p95 ms |    tok/s |   chrF++ |                Det-Pass |     Gloss | Notes                                                                               |
| --------------------------- | -------- | ------------ | ------: | -----: | ------: | -------: | -------: | ----------------------: | --------: | ----------------------------------------------------------------------------------- |
| **`Gemma 4 26B UD-IQ4_XS`** | 13.60 GB | ALL (n=288)  | **497** |    491 | **789** | **59.0** |     72.9 | **99.0%** (HO **100%**) | **99.6%** | Kept default: fastest, smallest, 144/144 Holdout (`dev-ko-05` `Jehovah` only flag). |
| `Gemma 4 26B UD-IQ4_NL`     | 13.61 GB | ALL (n=288)  |     522 |    508 |     821 |     55.9 |     73.0 | **99.0%** (HO **100%**) | **99.6%** | Tied Holdout accuracy, slightly slower.                                             |
| `Gemma 4 26B MXFP4_MOE`     | 16.55 GB | ALL (n=288)  |     547 |    540 |     847 |     53.9 |     73.2 |        97.9% (HO 99.3%) |     99.2% | 3 GB heavier, 50 ms slower, lower Holdout `chrF++` (`72.2` vs `73.2`).              |
| **`Qwen3-4B Q4_K_M`**       | 2.50 GB  | DEV (n=48)   | **349** |    317 | **544** | **80.2** |     62.8 |               **93.8%** | **96.2%** | Kept default: fits ≤ 400 ms Fast budget; matches WebGPU Q4.                         |
| `Qwen3-4B Q6_K`             | 3.31 GB  | DEV (n=48)   |     411 |    372 |     687 |     66.5 | **63.6** |                   93.8% |     96.2% | Over 400 ms budget; repeated identical 4B errors.                                   |
| `Qwen3-4B Q8_0`             | 4.28 GB  | DEV (n=48)   |     477 |    453 |     797 |     54.9 |     62.8 |                   91.7% |     95.5% | Slower and lower pass rate — confirms 4B capacity limits, not quantization.         |

### Per-Category Det-Pass % (`v3`, Dev + Holdout)

| Category             | `gemma4-26b` | `qwen3-4b` | `qwen35-9b` | `hymt-1.8b` | `translategemma-4b` | `translategemma-12b` |
| -------------------- | -----------: | ---------: | ----------: | ----------: | ------------------: | -------------------: |
| announcement-numbers |     **100%** |   **100%** |         71% |         76% |            **100%** |             **100%** |
| church-idiom         |     **100%** |        94% |    **100%** |         61% |                 73% |                  76% |
| church-title         |     **100%** |     **0%** |         67% |      **0%** |                 67% |                  67% |
| code-switch          |     **100%** |   **100%** |    **100%** |    **100%** |                 75% |             **100%** |
| cold-no-context      |     **100%** |   **100%** |    **100%** |    **100%** |            **100%** |             **100%** |
| custom-glossary      |     **100%** |   **100%** |         80% |         80% |                 80% |             **100%** |
| greeting             |     **100%** |   **100%** |    **100%** |         25% |                 50% |             **100%** |
| mid-clause-fragment  |     **100%** |   **100%** |    **100%** |    **100%** |            **100%** |             **100%** |
| prayer-register      |     **100%** |   **100%** |    **100%** |         60% |                 80% |                  90% |
| pro-drop             |     **100%** |        83% |    **100%** |         79% |                 75% |                  88% |
| scripture-quote      |     **100%** |        93% |         64% |         64% |                 81% |                  71% |
| short-trap           |     **100%** |   **100%** |    **100%** |    **100%** |                 88% |             **100%** |
| sov-complex          |     **100%** |   **100%** |         83% |         67% |                 50% |             **100%** |
| stt-noise            |          86% |        86% |         86% |         57% |                 86% |             **100%** |

### Blind Cross-Judge Rubric (Holdout, 1–5 Scale)

| Candidate             | Judge (`gemma4` / `qwen35`) | Self? |   n | Faithfulness | No-Hallucination | Register | Fluency |      Avg |
| --------------------- | --------------------------- | :---: | --: | -----------: | ---------------: | -------: | ------: | -------: |
| **`Gemma 4 26B-A4B`** | `gemma4-26b-a4b`            |  yes  |  48 |         4.88 |             4.98 |     4.88 |    5.00 | **4.93** |
| **`Gemma 4 26B-A4B`** | `qwen35-9b`                 |  no   |  47 |         4.91 |             5.00 |     4.94 |    5.00 | **4.96** |
| `Qwen 3.5 9B`         | `gemma4-26b-a4b`            |  no   |  48 |         4.58 |             4.98 |     4.54 |    4.71 |     4.70 |
| `Qwen 3.5 9B`         | `qwen35-9b`                 |  yes  |  48 |         4.69 |             4.94 |     4.73 |    4.85 |     4.80 |
| `HY-MT1.5-1.8B`       | `gemma4-26b-a4b`            |  no   |  48 |         4.31 |             4.94 |     4.06 |    4.67 |     4.49 |
| `HY-MT1.5-1.8B`       | `qwen35-9b`                 |  no   |  48 |         4.33 |             4.94 |     4.27 |    4.83 |     4.59 |
| `Qwen3-4B`            | `gemma4-26b-a4b`            |  no   |  48 |         4.19 |             4.85 |     4.02 |    4.50 |     4.39 |
| `Qwen3-4B`            | `qwen35-9b`                 |  no   |  48 |         4.21 |             4.81 |     4.29 |    4.65 |     4.49 |

### Browser WebGPU (`Default`: `Whisper Turbo` + `Qwen3-4B`, Edge 159, M5 Pro, `shader-f16=true`, 96 Items)

Measured with **both** `onnx-community/whisper-large-v3-turbo` (`fp16` encoder + `q4f16` decoder) and `onnx-community/Qwen3-4B-Instruct-2507-ONNX` (`q4f16`) resident simultaneously in two Web Workers inside **Microsoft Edge 159** (`metal-3`, `maxBufferSize: 4 GiB`).

- **Cold load & storage:** `135.5 s` total download + load + warmup (`43.7 s` + `0.7 s` warmup for Whisper Turbo; `90.0 s` + `1.1 s` warmup for `Qwen3-4B`); **4,193 MB** (~4.09 GiB) cached (Edge origin quota auto-expanded `10.0 → 14.1 GiB`). **0 crashes / 0 `device.lost`** across 9 solo STT clips, all 96 MT items, and 8 concurrent overlap rounds.
- **Solo STT (with `Qwen3-4B` resident):** `637–818 ms` steady on 3.4–8.5 s clips (`1,117 ms` on `long-ko-01` 20.7 s; `1,280 ms` on first clip including shader compile).
- **First real translation (after `"Hi"` warmup):** `1,693 ms` (`1,046 ms` TTFT, `37.1 tok/s`).

| Slice (`Qwen3-4B q4f16`, WebGPU) |   n |   Mean ms | p50 ms | p95 ms | max ms |  TTFT mean | Decode mean |    tok/s | chrF++ |  Det-Pass |     Gloss | Hall-Free |   Reg (KO) |
| -------------------------------- | --: | --------: | -----: | -----: | -----: | ---------: | ----------: | -------: | -----: | --------: | --------: | --------: | ---------: |
| **Overall**                      |  96 | **1,142** |  1,106 |  1,575 |  1,711 | **672 ms** |      471 ms | **49.7** |   58.7 | **91.7%** | **95.8%** |     99.0% | **100.0%** |
| Dev                              |  48 |     1,130 |  1,056 |  1,622 |  1,711 |     684 ms |      445 ms |     49.6 |   61.2 |     91.7% |     94.7% |    100.0% |     100.0% |
| Holdout                          |  48 |     1,155 |  1,157 |  1,450 |  1,682 |     659 ms |      496 ms |     49.7 |   56.3 |     91.7% |     96.9% |     97.9% |     100.0% |
| KO→EN                            |  67 |     1,116 |  1,086 |  1,501 |  1,711 |     704 ms |      413 ms |     49.4 |   66.0 |     89.6% |     94.5% |     98.5% |          — |
| EN→KO                            |  29 |     1,202 |  1,196 |  1,622 |  1,682 |     598 ms |      604 ms |     50.2 |   41.9 |     96.6% |     98.8% |    100.0% |     100.0% |

_Quality matches Local Server `Qwen3-4B Q4_K_M` (`56.3` vs `56.2` Holdout `chrF++`, `91.7%` vs `91.0%` Holdout pass, `100%` script/format clean; 8 failures total: `ko-17`, `ho-acts-08`, `dev-ko-05`, `dev-ko-09`, `dev-ko-15`, `ho-acts-05`, `ho-acts-07`, `ho-en-04`). Decode runs at **~67%** of Metal speed (`49.7` vs `74–80 tok/s`), while **59% of latency (`672 / 1,142 ms`) is prefill/TTFT** because Transformers.js re-prefills the static system prompt without KV-cache reuse (vs `98 ms` in `llama-server`). End-to-end pause-to-caption is **~2.5–3.1 s** (`~0.7 s` VAD + `~0.65–0.8 s` STT + `~1.1–1.6 s` MT) vs **~1.4 s** on Local Server Default._

#### Concurrent STT + MT Contention (`Whisper Turbo` + `Qwen3-4B`, Same GPU)

| Overlap Scenario                           | Solo STT → Concurrent STT                | Solo MT → Concurrent MT                                     | Concurrent Wall |
| ------------------------------------------ | ---------------------------------------- | ----------------------------------------------------------- | --------------: |
| KO 2 s interim + long MT (`ko-02`)         | `1,280*` → `1,143 ms`                    | `994` → **`1,221 ms`** (`+23%`, `31.3 tok/s`)               |        1,221 ms |
| KO full 7.3 s + long MT (`ko-02`)          | `1,280*` → **`1,327 ms`**                | `994` → **`1,250 ms`** (`+26%`, `29.5 tok/s`)               |        1,327 ms |
| EN 2 s interim + short MT (`dev-ko-01/02`) | `652` → **`1,034–1,050 ms`** (`+59–61%`) | `545–561` → **`941–955 ms`** (`+70–73%`, `11.6–14.7 tok/s`) |  1,034–1,050 ms |
| EN full 4.2 s + short MT (`dev-ko-01/02`)  | `652` → **`1,077–1,080 ms`** (`+65–66%`) | `545–561` → **`958–984 ms`** (`+71–76%`, `13.8–14.2 tok/s`) |  1,077–1,080 ms |

_\*`ko-01` solo (`1,280 ms`) was the first STT clip and included first-clip shader compilation; steady 5–7 s KO clips ran `692–722 ms` solo._

### Key Translation Findings & Preset Status

- **`--swa-full` cut prefill 46–67%:** Prevented sliding-window prefix eviction in `llama-server`, raising KV-cache hits from `1% → 73%` (`TranslateGemma 3 4B`), `1% → 66%` (`TranslateGemma 3 12B`), and `52% → 68%` (`Gemma 4 26B-A4B`, `594 → 497 ms`).
- **Best runtime knobs:** `MAX_CONTEXT_SEGMENTS = 1` beat `0` and `2`; `temperature = 0.15` beat `0.0`; `q8_0` KV cache beat `q4_0` and `f16`; disabling `cache_prompt` regressed latency `+33%` to `+54%`; `computeMaxTranslationTokens` matched fixed `384` with zero truncations.
- **Code fixes retained:** EN→KO reverse-swap collision (`"God the Father"` → `"하나님 아버지"`, `"Holy Spirit"` → `"성령"`), plural/possessive English glossary matching (`findEnglishTermSpan`), `-지라도`/`-하여` SOV connectives (`22/24 → 24/24`), and `stripThinkingTags` / strict-Jinja TranslateGemma fallback.
- **Active presets & no-fine-tuning policy:** Browser WebGPU now ships a single `Default` preset (`Whisper Turbo` + `Qwen3-4B`); `Light` (Chrome Translator) and `Moderate` (`HY-MT1.5-1.8B`) were removed after the M5 Pro WebGPU dry run confirmed `Default` is stable and keeps up with live sermon cadence. Local Server exposes `gemma4-26b-a4b` (default) and `qwen3-4b` (fast); `hymt-1.8b`, `translategemma-4b`, `translategemma-12b`, and `qwen35-9b` remain benchmark/judge-only in `scripts/eval-translation.ts`, and `LFM2.5-24B-A2B` is excluded. `Qwen3-4B` trails `Gemma 4 26B-A4B` by `−17.0 chrF++` on Holdout KO→EN (`HY-MT1.5-1.8B` trails sharply on EN→KO at `51.7%` pass and `85.8%` glossary) — future quality work focuses strictly on prompt tuning, inference tuning, and off-the-shelf model upgrades (no model fine-tuning); see [Roadmap Priority 2](./roadmap.md#priority-2--prompt-and-inference-tuning-browser-default).

---

## Reproducing the Benchmarks

```bash
# Start Local Server (defaults: cohere-transcribe-2.0 + gemma4-26b-a4b)
bun run local-ai
# Fast 8–16 GB setup:
STT_PRESET=cohere-transcribe-2.0-nano LLM_PRESET=qwen3-4b bun run local-ai
# Prompt-steerable Whisper STT (requires brew install whisper.cpp):
STT_PRESET=whisper-large-v3-turbo bun run local-ai

# STT (207-clip full suite; use --profile fast for 64 clips)
bun run eval-stt --preset cohere-transcribe-2.0 --profile full --prompt-mode none --post-correct --out /tmp/eval-stt-cohere2.json
bun run eval-stt --preset whisper-large-v3-turbo --profile full --prompt-mode app --post-correct --out /tmp/eval-stt-whisper.json
bun run eval-stt --compare /tmp/eval-stt-cohere2.json /tmp/eval-stt-whisper.json

# Streaming VAD & concurrent LLM contention probe
bun run eval-stt-pipeline --preset cohere-transcribe-2.0 --prompt-mode none --hang-ms 700 --post-correct
bun run eval-stt --preset cohere-transcribe-2.0 --profile fast --prompt-mode none --with-llm http://localhost:8080/v1

# Browser WebGPU STT via Microsoft Edge
bun run eval-stt-webgpu --preset webgpu-whisper-turbo --profile fast --prompt-mode app --post-correct --out /tmp/eval-webgpu.json

# Translation (96-item Dev + Holdout suite, auto-spawns llama-server)
bun run eval-translation --sweep gemma4-26b-a4b qwen3-4b qwen35-9b hymt-1.8b --suite all --runs 3 --out-dir /tmp/eval-sweep
bun run eval-translation --compare /tmp/eval-sweep/eval-*.json

# Blind cross-judge (local preset or OpenAI-compatible API via --judge-url + EVAL_JUDGE_API_KEY)
bun run eval-translation --judge-preset qwen35-9b --judge-split holdout --judge-files /tmp/eval-sweep/eval-gemma4-26b-a4b.json /tmp/eval-sweep/eval-qwen3-4b.json
```
