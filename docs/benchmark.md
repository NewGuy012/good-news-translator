# KO↔EN Speech-to-Text & Translation Benchmarks

Live benchmarks run on an **Apple M5 Pro (24 GB unified memory)** with `llama-server 1.2.0` (`b13368`, Metal Flash Attention `-fa on`, `-np 1`) and `whisper-server 1.9.6` (Metal) using:

- **STT suite (`bun run eval-stt`):** 70 deterministic 16 kHz WAV clips (471 s total) — **23 sermon lines** (20 KO + 3 EN, neural male/female voices), **6 sanctuary acoustics clips** (reverb + ~18 dB SNR HVAC noise), **35 real human recordings** (20 Zeroth-Korean test + 15 LibriSpeech clean/other), and **6 edge cases** (2.5 s silence, room noise, organ hum + short `아멘` / `할렐루야` / `Amen`).
- **Translation suite (`bun run eval-translation`):** 96 items across 6 multi-sermon arcs — **48 Dev** (23 legacy Ephesians 2 + 15 KO→EN edge cases + 10 EN→KO Romans 8) and **48 unseen Holdout** (20 KO→EN Acts 1 + 12 cold/no-context KO→EN stress + 16 EN→KO Philippians 4), scored with deterministic checks (glossary, anti-hallucination, numbers/ordinals, length ratio, script, format, Korean register), `chrF++`, `llama-server` prefill/decode/KV-cache timings, and optional blind LLM-as-a-Judge rubric scoring.

> Browser (WebGPU) model quality follows the same underlying weights and prompts as Local Server (`whisper-large-v3-turbo` + `Qwen3-4B` / `HY-MT1.5-1.8B`). WebGPU timings were not measured separately here. TranslateGemma 3 was removed from Browser WebGPU presets (superseded by `Heavy` / `Qwen3-4B`); its Local Server numbers remain below for reference only.

## Quick Comparison Matrix

| Setup                                  | Best Preset (STT + Translation)                            | Combined Speed             | Quality         | RAM / Download | Best For                                                      |
| -------------------------------------- | ---------------------------------------------------------- | -------------------------- | --------------- | -------------- | ------------------------------------------------------------- |
| **Local Server (Best)**                | `cohere-transcribe-2.0` + `gemma4-26b-a4b` _(Defaults)_    | **~0.21 s + ~0.50 s/line** | Best            | ~17.3 GB RAM   | 24 GB Apple Silicon Mac — noisy sanctuaries & sermon KO↔EN    |
| **Local Server (Fast / 8–16 GB)**      | `cohere-transcribe-2.0-nano` + `qwen3-4b`                  | **~0.08 s + ~0.35 s/line** | Very good       | ~4.0 GB RAM    | 8–16 GB laptops or lowest possible end-to-end latency         |
| **Local Server (Custom-Glossary STT)** | `whisper-large-v3-turbo` (`q8_0` + VAD) + `gemma4-26b-a4b` | **~0.32 s + ~0.50 s/line** | Very good       | ~15.9 GB RAM   | Churches needing prompt biasing for unusual local names       |
| **Browser WebGPU (Best / Default)**    | `Heavy` (`Whisper Turbo` + `Qwen3-4B`)                     | Slower than Local Server   | Best in browser | ~4.36 GB total | Zero local server setup with topic, glossary & 1-line context |
| **Browser WebGPU (Fast)**              | `Moderate` (`Whisper Turbo` + `HY-MT1.5-1.8B`)             | Fastest local ONNX         | Good            | ~2.70 GB total | Lower-memory laptops; fast dedicated MT with matched glossary |
| **Browser WebGPU (Zero-Download MT)**  | `Light` (`Whisper Turbo` + `Chrome Translator`)            | Fastest                    | Basic           | ~1.47 GB total | Desktop Chrome 138+ with built-in AI (STT only downloaded)    |

_Browser download totals include `onnx-community/whisper-large-v3-turbo` (~1.47 GB)._

---

## Speech-to-Text (STT) Benchmark Results

Suite: **20 KO + 3 EN sermon lines** (shared topic `에베소서 2장 — 구원은 하나님의 은혜`, custom glossary `김목사님`, `은혜교회`, homophones `보혈`/`회개`, church titles), **6 reverberant/noisy KO sanctuary clips**, **20 real Zeroth-Korean** + **15 real LibriSpeech** human speakers, and **6 hallucination/short-utterance edge cases**. All top presets kept **3/3** short utterances (`아멘`, `할렐루야`, `Amen`) and scored **0.00%** EN sermon WER.

### Tuned Production Presets (`v1 → v2`) & All Candidates

| Model                                              | Engine         | Size     | Mean (p95)                 | RTFx      | Sermon KO CER |       Terms | Noisy KO CER | Real KO CER | Real EN WER | Silence Clean (Raw→App) | License    | Notes                                                                                                                   |
| -------------------------------------------------- | -------------- | -------- | -------------------------- | --------- | ------------: | ----------: | -----------: | ----------: | ----------: | :---------------------: | ---------- | ----------------------------------------------------------------------------------------------------------------------- |
| **`Cohere Transcribe 2.0` (`Q8_0`)** _(Default)_   | `llama-server` | ~2.26 GB | **211 ms** (435 ms)        | **31.9×** |     **1.18%** | 68/70 (97%) |    **1.09%** |   **1.13%** |   **3.68%** |      **3/3 → 3/3**      | Apache-2.0 | Best noisy-sanctuary CER (2.5× fewer errors than v1 Whisper), 41% faster, zero hallucinations, no `whisper.cpp` needed. |
| **`Cohere Transcribe 2.0 Nano` (`Q8_0`)**          | `llama-server` | ~473 MB  | **79 ms** (133 ms)         | **84.7×** |     **0.29%** |   **70/70** |        2.17% |   **1.13%** |   **3.16%** |        2/3 → 2/3        | Apache-2.0 | 4.5× faster than v1 Whisper; clean on HVAC noise & organ hum (only digital zeros fail, which VAD never sends).          |
| **`Whisper Large v3 Turbo` (`q8_0` + VAD)** _(v2)_ | `whisper-srv`  | ~874 MB  | **321 ms** (412 ms)        | 21.0×     |     **1.33%** |   **70/70** |    **2.17%** |   **1.13%** |       4.21% |  **3/3 → 3/3** (7 ms)   | MIT        | Supports glossary/topic prompting; v2 VAD + prompt cut max latency `1750 → 444 ms` and fixed `0/3 → 3/3` silence.       |
| **`Whisper Large v3` (`q5_0` + VAD)** _(v2)_       | `whisper-srv`  | ~1.08 GB | 593 ms (909 ms)            | 11.3×     |     **0.88%** |   **70/70** |    **2.17%** |       1.35% |   **3.16%** |  **3/3 → 3/3** (6 ms)   | MIT        | Full 32-layer decoder; lowest prompt-steerable KO sermon CER and tied-best real EN WER, ~2× slower than Turbo.          |
| `Whisper Large v3 Turbo` (`q5_0` + VAD) _(v2)_     | `whisper-srv`  | ~574 MB  | 331 ms (415 ms)            | 20.4×     |         1.33% |   **70/70** |        2.17% |       1.35% |       4.21% |  **3/3 → 3/3** (8 ms)   | MIT        | Previous default quant after v2 tuning; `q8_0` is faster (`321 ms`) and cleaner on real KO (`1.13%` vs `1.35%`).        |
| `Whisper Large v3 Turbo` (`q5_0`) _(v1 baseline)_  | `whisper-srv`  | ~574 MB  | 357 ms (399 ms, max 1.7s)  | 18.8×     |         1.47% | 69/70 (99%) |        2.72% |   **0.90%** |       4.21% |        0/3 → 1/3        | MIT        | Untuned baseline: hallucinated `감사합니다.` / `한글자막` on silence/organ and dropped periods on `ko-01`–`ko-12`.      |
| `Whisper Large v3 Turbo` (`f16`) _(v1)_            | `whisper-srv`  | ~1.62 GB | 351 ms (390 ms)            | 19.2×     |         1.47% | 69/70 (99%) |        2.72% |       0.90% |       4.21% |        0/3 → 1/3        | MIT        | 2× larger than `q8_0` with worse sermon CER (`단일지라도` on `ko-12`).                                                  |
| `Whisper Large v3` (`f16`) _(v1)_                  | `whisper-srv`  | ~3.10 GB | 764 ms (1066 ms, max 6.3s) | 8.8×      |         1.18% |       70/70 |        2.17% |       1.13% |       4.21% |        0/3 → 0/3        | MIT        | 3× larger and slower than `q5_0` with slightly higher sermon CER.                                                       |
| `Qwen3-ASR 1.7B` (`Q8_0`, `--temp 0`)              | `llama-server` | ~2.52 GB | 326 ms (607 ms)            | 20.7×     |         1.03% | 69/70 (99%) |        4.35% |       1.24% |   **3.16%** |        2/3 → 2/3        | Apache-2.0 | Strong clean KO/EN (`보혈` zero-shot), but degraded on noisy sanctuary clips (`4.35%`) and emitted `嗯。` on silence.   |
| `Qwen3-ASR 0.6B` (`Q8_0`, `--temp 0`)              | `llama-server` | ~1.02 GB | 175 ms (325 ms)            | 38.4×     |         2.65% | 65/70 (93%) |        4.89% |       2.48% |       3.68% |        2/3 → 2/3        | Apache-2.0 | Turned `에베소서` into `앱의 소서` and `낙심` into `낚시`; echoed prose prompt verbatim on silence.                     |
| `Whisper Large v2` (`q5_0`) _(v1)_                 | `whisper-srv`  | ~1.08 GB | 636 ms (940 ms)            | 10.6×     |         2.06% |       70/70 |        2.17% |       2.71% |       4.21% |        0/3 → 0/3        | MIT        | Higher Korean CER; echoed prompt text verbatim on silence and misheard `아멘` as `아맨`.                                |
| `Whisper Medium` (`q8_0`) _(v1)_                   | `whisper-srv`  | ~823 MB  | 390 ms (563 ms)            | 17.2×     |         3.39% | 66/70 (94%) |        5.43% |       2.60% |       4.74% |        0/3 → 1/3        | MIT        | Misheard `에베소서 2장` as `앱에 서서 두장`; slower and far less accurate than Turbo `q8_0`.                            |

_Rare church-term spot check (`하박국 2장 4절`, `스바냐 3장 17절`, `새생명침례교회 정현우 담임목사님`, `축도`, `사도신경`, `성찬`, `그레이스`): both `Cohere Transcribe 2.0` (`160–200 ms`) and `Cohere Transcribe 2.0 Nano` (`66–80 ms`) transcribed all rare terms—including `스바냐`—accurately zero-shot without a prompt, whereas `Whisper Large v3 Turbo` wrote `스바니아` even with `스바냐` in its prompt._

### STT Tuning Takeaways

- **Compact, punctuated Whisper prompts (`400` → `180` chars, `294` → `112` Whisper BPE tokens):** In v1, a 395-char Korean prompt expanded to **294 Whisper BPE tokens**, exceeding both Browser WebGPU's `160`-token cap and `whisper.cpp`'s `224`-token cap. Right-aligned truncation silently dropped the sermon topic, Bible books, and custom glossary (`김목사님`, `은혜교회`) and even sliced mid-UTF-8 Hangul bytes in `stt.worker.ts` (`의`), while the unpunctuated comma+`|` list caused Whisper to drop periods on `ko-01`–`ko-12`. Putting a ~68-char word-boundary tail first, followed by punctuated topic + custom terms + confusable homophones (`보혈`, `회개`, `여호와`, `성령님`, `독생자`, `권사님`, `집사님`, `중보기도`) cut prompt tokens by **62%**, restored sentence-ending periods across every line, and improved Whisper Noisy KO CER (`2.72%` → `2.17%`) and Term Recall (`99%` → `100%`).
- **Server-side Silero VAD v6.2 + `250 ms` padding for `whisper-server`:** Untuned Whisper hallucinated `감사합니다.` / `한글자막 by 한효정` / `기도하라.` on **3/3** silence, HVAC noise, and organ-hum clips and spiked to `1.7–6.3 s` in temperature-fallback loops. Enabling `--vad --vad-model ggml-silero-v6.2.0.bin -vp 250 -vt 0.45 -sns -nf -nt` turned all three into `<empty>` in **6–8 ms** (`3/3` raw clean) while keeping `3/3` short utterances (`아멘`, `할렐루야`, `Amen`). Note that `whisper-server`'s default `-vp 30` (30 ms) clipped leading consonants (`Concord` → `The Concorde`, degrading LibriSpeech WER `4.21%` → `4.74%`); widening `-vp` to `250 ms` restored full real-speech accuracy.
- **Greedy decoding (`--temp 0`) on `llama-server` ASR:** `llama-server`'s `/v1/audio/transcriptions` defaults to sampling at `temp=0.8`, causing noticeable run-to-run variance on Cohere Transcribe (`0.68%`–`1.47%` real KO CER) and Qwen3-ASR. Passing `--temp 0` made decoding deterministic and boosted `Cohere Transcribe 2.0 Nano` to **0.29% Sermon KO CER** (`70/70` terms) at **79 ms** mean latency.
- **Beam search (`-bs 5`) not worth it on Whisper Turbo:** On `whisper-large-v3-turbo-q8_0`, `-bs 5` slowed inference (`332 → 346 ms`) and slightly hurt Zeroth-Korean CER (`1.35% → 1.58%`) vs. greedy decoding.

### Issues Found & Fixed During Live STT Testing

1. **Whisper prompt token overflow & UTF-8 slicing (`src/shared/ai.ts`, `src/client/workers/stt.worker.ts`):** Tightened `MAX_STT_PROMPT_LENGTH` (`400 → 180`), prioritized homophone-prone terms after a short word-boundary tail with clean punctuation, picked the language-matching side of `KO = EN` custom glossary rows for `en` prompts, and replaced raw `encoded.slice(-160)` token slicing in `stt.worker.ts` with word/character-boundary trimming before tokenization.
2. **Whisper silence/organ hallucinations & retry stalls (`scripts/local-ai.ts`):** Auto-downloaded `ggml-silero-v6.2.0.bin` (864 KB) for Whisper presets and enabled `--vad -vp 250 -vt 0.45 -sns -nf -nt`, cutting silence/organ latency from `0.3–6.3 s` to `6–8 ms` (`0/3 → 3/3` clean).
3. **Long subtitle & foreign-script silence hallucinations (`src/shared/ai.ts`):** Widened `cleanTranscriptText` hallucination phrase length slack (`+12 → +36`) to catch `"자막 제공 및 자막 제공 및 광고를 포함하고 있습니다."` and dropped pure non-Hangul/non-Latin filler (`"嗯。"`) in Korean mode.
4. **Non-deterministic `llama-server` ASR decoding (`scripts/local-ai.ts`):** Passed `--temp 0` for `llama-server` STT presets (`cohere-transcribe-2.0`, `cohere-transcribe-2.0-nano`) and added `STT_PRESET` selection so default `bun run local-ai` requires only `brew install llama.cpp`.

---

## Full Local Server Translation Benchmark Results

Suite: **96 items** (`48 Dev` + `48 unseen Holdout`; **67 KO→EN** + **29 EN→KO**) across greetings, custom glossary overrides, Scripture quotes, omitted-subject lines (`pro-drop`), complex SOV sentences, church idioms & titles, unseen STT homophones/spacing noise, short conversational traps, announcements with numbers/times, Konglish code-switching, mid-clause VAD fragments, prayer register, and cold zero-context lines. All tuned `v3` runs scored **24/24 (100%)** on the expanded Korean/English SOV clause-completion check, **100%** script clean (except `Qwen 3.5 9B` baseline leaking Hanzi), and **100%** format clean.

> Latency budgets on M5 Pro (24 GB): **Default tier ≤ 600 ms mean / ≤ 1,000 ms p95**, **Fast tier ≤ 400 ms mean / ≤ 700 ms p95**.

### Final Tuned (`v3`, Multi-Run) vs. Baseline (`v2`, 1-Run)

`v3` combines `MAX_CONTEXT_SEGMENTS = 1`, `computeMaxTranslationTokens`, EN→KO reverse-swap collision fix, English plural/possessive glossary matching, generalized church terms & `하십시오체`/STT rules, and `--swa-full` for Gemma 4 / TranslateGemma presets (`-c 4096` for `sermon` presets, `q8_0` KV cache, `--cache-reuse 256`).

| Model / Quant                                         | Prompt   | Runs | Mean (v2 → v3)               | p50    | p95     | max     | Prefill       | Decode | Cache      | tok/s     | Dev chrF++ |  Dev Pass | HO chrF++ |    HO Pass |     Gloss |  Hall-Free |        Num |        Reg |
| ----------------------------------------------------- | -------- | ---: | ---------------------------- | ------ | ------- | ------- | ------------- | ------ | ---------- | --------- | ---------: | --------: | --------: | ---------: | --------: | ---------: | ---------: | ---------: |
| **`Gemma 4 26B-A4B`** (`UD-IQ4_XS`, 13.6 GB) _(Def.)_ | `sermon` |    3 | 594 → **497 ms** (-16%)      | 491 ms | **789** | 864 ms  | 204 → **110** | 385 ms | 52→**68%** | 59.0      |       72.7 | **97.9%** |  **73.2** | **100.0%** | **99.6%** | **100.0%** | **100.0%** | **100.0%** |
| **`Qwen3-4B`** (`Q4_K_M`, 2.50 GB) _(Fast)_           | `sermon` |    3 | 389 → **410 ms**¹ (349 cool) | 411 ms | **618** | 871 ms  | 110 → **98**  | 311 ms | 58→**68%** | 74.0¹     |       62.9 |     93.8% |      56.2 |      91.0% |     96.6% |      99.3% | **100.0%** | **100.0%** |
| `Qwen 3.5 9B` (`Q4_K_M`)                              | `sermon` |    2 | 732 → 738 ms                 | 727 ms | 1082    | 2112 ms | 258 → 217     | 520 ms | 53→62%     | 42.6      |       64.9 |     87.5% |      64.4 |      89.6% |     93.2% |      99.0% | **100.0%** | **100.0%** |
| **`HY-MT1.5-1.8B`** (`Q4_K_M`, Browser `Moderate`)    | `hymt`   |    3 | 202 → **199 ms**             | 194 ms | **321** | 446 ms  | 33 → **17**   | 181 ms | 19→**71%** | **142.3** |       56.4 |     70.8% |      53.1 |      68.8% |     85.8% |      97.9% | **100.0%** | **100.0%** |
| `TranslateGemma 3 4B` (`Q4_K_M`, _legacy_)            | `tg`     |    3 | 468 → **370 ms** (-21%)      | 362 ms | **591** | 702 ms  | 154 → **51**  | 316 ms | 1→**73%**  | 73.6      |       53.9 |     73.6% |      54.2 |      84.0% |     91.9% | **100.0%** |      99.3% |      93.1% |
| `TranslateGemma 3 12B` (`i1-Q4_K_M`, _legacy_)        | `tg`     |    2 | 1260 → **973 ms** (-23%)     | 972 ms | 1528    | 1993 ms | 507 → **176** | 791 ms | 1→**66%**  | 29.7      |       62.4 |     90.6% |      62.4 |      87.5% |     96.0% | **100.0%** |      99.0% | **100.0%** |
| `LFM2.5-24B-A2B` (`Q4_K_M`, _excluded_)               | `sermon` |    1 | 2198 ms _(budget=0)_         | 1759   | 3945    | 4188 ms | 303 ms        | 1893   | 28%        | 108.4     |       25.7 |     18.8% |      28.2 |      25.0% |     70.3% |      88.5% |      95.8% | **100.0%** |

¹ _`Qwen3-4B` (`Q4_K_M`) measured **349 ms mean / 544 ms p95 / 80.2 tok/s** on single-run `dev` before sustained back-to-back 26B MoE runs lowered sustained throughput (`74.0 tok/s`). EN→KO on `Qwen3-4B v3` reached **87/87 (100.0%)** pass, **100%** glossary, **100%** hall-free, and **100%** register across all 3 runs; its misses were KO→EN (`church-title`, `pro-drop`, `stt-noise`). `LFM2.5-24B-A2B` ignored `--reasoning off` and emitted untagged chain-of-thought into `message.content` even with `--reasoning-budget 0`, so it is excluded._

### Targeted Quantization Sweep (Top 2 Winners)

| Model / Quant               | Size     | Split / Runs | Mean ms | p50 ms |  p95 ms |    tok/s |   chrF++ |                Det-Pass |     Gloss | Notes                                                                                 |
| --------------------------- | -------- | ------------ | ------: | -----: | ------: | -------: | -------: | ----------------------: | --------: | ------------------------------------------------------------------------------------- |
| **`Gemma 4 26B UD-IQ4_XS`** | 13.60 GB | ALL (n=288)  | **497** |    491 | **789** | **59.0** |     72.9 | **99.0%** (HO **100%**) | **99.6%** | Kept default: fastest, smallest, 144/144 Holdout (`dev-ko-05` `Jehovah` only flag).   |
| `Gemma 4 26B UD-IQ4_NL`     | 13.61 GB | ALL (n=288)  |     522 |    508 |     821 |     55.9 |     73.0 | **99.0%** (HO **100%**) | **99.6%** | Tied Holdout accuracy (`73.3` vs `73.2 chrF++`), slightly slower; no need to churn.   |
| `Gemma 4 26B MXFP4_MOE`     | 16.55 GB | ALL (n=288)  |     547 |    540 |     847 |     53.9 |     73.2 |        97.9% (HO 99.3%) |     99.2% | 3 GB heavier, 50 ms slower, lower Holdout `chrF++` (`72.2` vs `73.2`), 1 missed num.  |
| **`Qwen3-4B Q4_K_M`**       | 2.50 GB  | DEV (n=48)   | **349** |    317 | **544** | **80.2** |     62.8 |               **93.8%** | **96.2%** | Kept default: only quant comfortably inside ≤ 400 ms Fast budget; matches WebGPU Q4.  |
| `Qwen3-4B Q6_K`             | 3.31 GB  | DEV (n=48)   |     411 |    372 |     687 |     66.5 | **63.6** |                   93.8% |     96.2% | Over 400 ms Fast budget; repeated identical `ko-07`/`ko-17`/`dev-ko-05` errors.       |
| `Qwen3-4B Q8_0`             | 4.28 GB  | DEV (n=48)   |     477 |    453 |     797 |     54.9 |     62.8 |                   91.7% |     95.5% | Slower and lower pass rate; confirms errors are 4B capacity limits, not quantization. |

### Per-Category Det-Pass % (`v3` Final Runs, Dev + Holdout)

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

### Blind Local Cross-Judge Rubric (Holdout, 1–5 Scale)

Both judges scored candidate outputs blind (no model name) against source text and gold references. Self-judged pairs are flagged (`yes`).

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

### Translation Prompt, Runtime & Ablation Takeaways

- **`--swa-full` unlocked massive KV-cache reuse on sliding-window models:** Without `--swa-full`, `llama-server` evicted prefix tokens on Gemma 3/4 checkpoints. Enabling `--swa-full` with `-c 4096` (2048 for TranslateGemma) jumped KV-cache hit rate from **1% → 73%** on `TranslateGemma 3 4B` (**468 → 370 ms**, prefill **-67%**), **1% → 66%** on `TranslateGemma 3 12B` (**1260 → 973 ms**, prefill **-65%**), and **53% → 68%** on `Gemma 4 26B-A4B` (**594 → 497 ms**, prefill **-46%**).
- **`MAX_CONTEXT_SEGMENTS = 1` outperformed `2` and `0`:** On `dev`, `ctx=0` hurt `Qwen3-4B` accuracy (`45/48 → 43/48`), while `ctx=1` matched or beat `ctx=2` across `Gemma 4 26B-A4B`, `Qwen3-4B`, and `Qwen 3.5 9B` (`+1.6 chrF++` on `Qwen 3.5 9B`) while trimming 13–45 ms of uncached prefill per line.
- **Keep `temperature = 0.15` for `sermon` and `q8_0` KV cache:** Greedy (`temp = 0`) scored slightly lower than `0.15` on `dev` for both `Qwen3-4B` (`62.3` vs `63.4 chrF++`, `44/48` vs `45/48`) and `Gemma 4 26B-A4B` (`72.3` vs `73.2 chrF++`). `q4_0` KV dropped `Qwen3-4B` pass rate from `45/48 → 42/48`, while `q8_0` beat `f16` on both speed and accuracy. Disabling `cache_prompt` regressed latency by **+33% to +54%** (`Qwen3-4B`: `378 → 504 ms`, `Gemma 4`: `606 → 930 ms`).
- **Dynamic output capping (`computeMaxTranslationTokens`):** Matched fixed `384` accuracy with zero truncations across all 96 items while bounding worst-case hallucination loops in both Local Server and Browser WebGPU workers.
- **Glossary & rule fixes resolved real EN→KO and SOV failures:** Fixing the EN→KO reverse-swap collision (`"God the Father"` → `"하나님 아버지"` instead of `"성부"`, `"Holy Spirit"` → `"성령"`), adding English plural/possessive matching (`trials`, `disciples`, `testimonies`, `pastor's`), tightening `하십시오체` + pure-Hangul guidance, and adding `-지라도`/`-하여` connectives fixed `dev-en-04` across all models, pushed `Qwen3-4B` EN→KO to **87/87 (100%)**, and raised SOV checks to **24/24**.
- **Historical `v1 → v2` wins retained:** Anti-hallucination framing (no unstated Scripture lines, citation tags, or `[Name]`), background topic labeling, compact STT homophone hints, and Tencent's untouched `HY-MT1.5` `XX<=>XX` template remain active.

### Issues Found & Fixed During Live Translation Testing

1. **EN→KO reverse-swap collision (`src/shared/ai.ts`):** `CORE_BIBLICAL_GLOSSARY` mapped `"God the Father"` to `"성부"` (overwriting `"하나님 아버지"`) and `"Holy Spirit"` to `"성령님"` (overwriting `"성령"`). Preserving first-entry priority on reverse swaps fixed `dev-en-04` across 5/6 models.
2. **English plural glossary misses (`src/shared/ai.ts`):** Whole-word matching missed `trials`, `disciples`, `prayers`, `testimonies`, and `pastor's`. Replaced with `findEnglishTermSpan`, matching inflections/possessives while still rejecting substring false positives (`facts` ≠ `Acts`, `remark` ≠ `Mark`).
3. **Korean SOV connective gaps (`src/shared/ai.ts`):** Added `"지라도"` (`있을지라도`) and `"하여"` (`대신하여`) to `KO_INCOMPLETE_CONNECTIVES` (`22/24 → 24/24`).
4. **SWA prefix eviction in `llama-server` (`scripts/local-ai.ts`):** Added `--swa-full` for Gemma 4 and TranslateGemma presets, cutting prefill latency by **46–67%**.
5. **Prior fixes retained:** Pass-through Gemma Jinja template for TranslateGemma (`0% → 98.5%`), `--no-mmproj`, strict-Jinja `chat_template_kwargs` fallback, and extended `stripThinkingTags`.

### Phase 2 LoRA Fine-Tuning Gate & Preset Notes

- **Phase 2 LoRA Gate — Triggered (awaiting approval before starting):**
  - `Qwen3-4B` (Fast / Browser `Heavy`) trails `Gemma 4 26B-A4B` on unseen Holdout by **-17.0 chrF++** (`56.2` vs `73.2`), **-9.0% Det-Pass** (`91.0%` vs `100.0%`), and **-0.47 to -0.54 Judge avg** (`4.39/4.49` vs `4.93/4.96`). Upgrading `Qwen3-4B` to `Q6_K`/`Q8_0` did **not** fix `church-title` (`0%`), `pro-drop` (`83%`), or `stt-noise` (`86%`), confirming these are 4B capacity gaps ideal for a targeted **KO→EN sermon LoRA adapter** (trained via `uv` + `mlx-lm` on separate non-overlapping parallel sermon data and served via `llama-server --lora`).
  - `HY-MT1.5-1.8B` (Browser `Moderate`) scored slightly higher than `Qwen3-4B` on cross-judge fluency (`4.49/4.59`) at **199 ms**, but trails sharply on EN→KO (`51.7%` pass) and glossary adherence (`85.8%`).
- **Preset recommendations (not modified automatically; pending approval):**
  - Keep `gemma4-26b-a4b` (`UD-IQ4_XS`) as Default and `qwen3-4b` (`Q4_K_M`) as Fast.
  - Do **not** add `LFM2.5-24B-A2B` (emits untagged CoT into output).
  - Consider removing legacy `translategemma-4b` / `translategemma-12b` (and possibly `qwen35-9b`, which is slower than `Gemma 4 26B-A4B` at `738 vs 497 ms` and occasionally leaks Hanzi / Psalm 23 lines) from the Local Server dropdown in a follow-up UI cleanup.

---

## Reproducing the Benchmarks

```bash
# Start Local Server (defaults: STT_PRESET=cohere-transcribe-2.0, LLM_PRESET=gemma4-26b-a4b):
bun run local-ai
# Fast 8–16 GB setup:
STT_PRESET=cohere-transcribe-2.0-nano LLM_PRESET=qwen3-4b bun run local-ai
# Prompt-steerable Whisper STT (requires brew install whisper.cpp):
STT_PRESET=whisper-large-v3-turbo bun run local-ai

# Run the 70-clip STT eval suite (caches audio under ~/.cache/good-news-translator/eval-stt):
bun run eval-stt --preset cohere-transcribe-2.0 --out /tmp/eval-stt-cohere2.json --show-all
bun run eval-stt --preset whisper-large-v3-turbo --out /tmp/eval-stt-whisper.json
bun run eval-stt --compare /tmp/eval-stt-cohere2.json /tmp/eval-stt-whisper.json

# Run the 96-item (48 dev + 48 holdout) translation eval with auto-spawned llama-server:
bun run eval-translation --spawn --preset gemma4-26b-a4b --suite all --runs 3 --out /tmp/eval-gemma4.json
bun run eval-translation --spawn --preset qwen3-4b --suite all --runs 3 --out /tmp/eval-qwen3.json

# Sweep multiple models and compare side-by-side (includes Dev/Holdout, timings & category table):
bun run eval-translation --sweep gemma4-26b-a4b qwen3-4b qwen35-9b hymt-1.8b --suite all --runs 3 --out-dir /tmp/eval-sweep
bun run eval-translation --compare /tmp/eval-sweep/eval-*.json

# Run blind LLM-as-a-Judge rubric scoring (local preset or any OpenAI-compatible API via --judge-url + EVAL_JUDGE_API_KEY):
bun run eval-translation --judge-preset qwen35-9b --judge-split holdout --judge-files /tmp/eval-gemma4.json /tmp/eval-qwen3.json
```
