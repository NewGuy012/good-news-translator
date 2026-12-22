# KO↔EN Speech-to-Text & Translation Benchmarks

Live benchmarks run on an **Apple M5 Pro (24 GB unified memory)** with `llama-server 1.2.0` (`b13368`, Metal Flash Attention `-fa on`, `-np 1`) and `whisper-server 1.9.6` (Metal) using:

- **STT suite (`bun run eval-stt`):** 70 deterministic 16 kHz WAV clips (471 s total) — **23 sermon lines** (20 KO + 3 EN, neural male/female voices), **6 sanctuary acoustics clips** (reverb + ~18 dB SNR HVAC noise), **35 real human recordings** (20 Zeroth-Korean test + 15 LibriSpeech clean/other), and **6 edge cases** (2.5 s silence, room noise, organ hum + short `아멘` / `할렐루야` / `Amen`).
- **Translation suite (`bun run eval-translation`):** 23 sermon lines — **20 consecutive KO→EN lines** (shared topic, custom glossary, Scripture quotes, church idioms, omitted-subject lines, and Whisper homophones `보열`/`회계`) + **3 EN→KO lines**.

> Browser (WebGPU) model quality follows the same underlying weights and prompts as Local Server (`whisper-large-v3-turbo` + `Qwen3-4B` / `HY-MT1.5-1.8B`). WebGPU timings were not measured separately here. TranslateGemma 3 was removed from Browser WebGPU presets (superseded by `Heavy` / `Qwen3-4B`); its Local Server numbers remain below for reference only.

## Quick Comparison Matrix

| Setup                                  | Best Preset (STT + Translation)                            | Combined Speed             | Quality         | RAM / Download | Best For                                                      |
| -------------------------------------- | ---------------------------------------------------------- | -------------------------- | --------------- | -------------- | ------------------------------------------------------------- |
| **Local Server (Best)**                | `cohere-transcribe-2.0` + `gemma4-26b-a4b` _(Defaults)_    | **~0.21 s + ~0.58 s/line** | Best            | ~17.3 GB RAM   | 24 GB Apple Silicon Mac — noisy sanctuaries & sermon KO↔EN    |
| **Local Server (Fast / 8–16 GB)**      | `cohere-transcribe-2.0-nano` + `qwen3-4b`                  | **~0.08 s + ~0.36 s/line** | Very good       | ~4.0 GB RAM    | 8–16 GB laptops or lowest possible end-to-end latency         |
| **Local Server (Custom-Glossary STT)** | `whisper-large-v3-turbo` (`q8_0` + VAD) + `gemma4-26b-a4b` | **~0.32 s + ~0.58 s/line** | Very good       | ~15.9 GB RAM   | Churches needing prompt biasing for unusual local names       |
| **Browser WebGPU (Best / Default)**    | `Heavy` (`Whisper Turbo` + `Qwen3-4B`)                     | Slower than Local Server   | Best in browser | ~4.36 GB total | Zero local server setup with topic, glossary & 2-line context |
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

Suite: **20 consecutive KO→EN sermon lines** (shared topic `에베소서 2장 — 구원은 하나님의 은혜`, custom glossary `김목사님 = Pastor Kim`, `은혜교회 = Grace Church`, Scripture quotes, church idioms, omitted-subject lines, and Whisper typos `보열`/`회계`) + **3 EN→KO lines**. All models scored **8/8** on the Korean SOV clause-completion check, **23/23** script clean, and **23/23** format clean after the fixes below.

| Model                                     | Prompt   | Mean (v1 → v2)              | p50        | p95        | max     | tok/s     | Glossary          | License       | Notes                                                                                     |
| ----------------------------------------- | -------- | --------------------------- | ---------- | ---------- | ------- | --------- | ----------------- | ------------- | ----------------------------------------------------------------------------------------- |
| **`Gemma 4 26B-A4B MoE`**                 | `sermon` | 743 ms → **575 ms** (-23%)  | **527 ms** | **832 ms** | 1006 ms | 58.5      | **65/65 (100%)**  | Apache-2.0    | NIV/ESV cadence, zero hallucinations, exact surnames, fixes `보열`/`회계`, natural EN→KO. |
| **`Qwen3-4B`**                            | `sermon` | 522 ms → **362 ms** (-31%)  | **340 ms** | **572 ms** | 657 ms  | **81.6**  | **65/65 (100%)**  | Apache-2.0    | Fastest full-context model (2.5 GB); occasional pronoun slip (`you Himself` on `ko-07`).  |
| `TranslateGemma 3 4B` _(reference only)_  | `tg`     | 476 ms → **444 ms** (-7%)   | **429 ms** | **611 ms** | 644 ms  | 78.8      | **64/65 (98.5%)** | Gemma Terms   | Removed from browser; legacy local preset. Clean once Jinja template bug is bypassed.     |
| `EXAONE 3.5 7.8B` _(removed)_             | `sermon` | 784 ms → **561 ms** (-28%)  | 518 ms     | 872 ms     | 1020 ms | 52.3      | 63/65 (96.9%)     | EXAONE 1.1-NC | Strong KO↔EN phrasing for 16 GB Macs; slower than Qwen3-4B, NC license.                   |
| `Kanana 1.5 8B` _(removed)_               | `sermon` | 859 ms → **619 ms** (-28%)  | 594 ms     | 900 ms     | 1077 ms | 51.3      | 61/65 (93.8%)     | Apache-2.0    | Strong natural EN→KO; leaked `<\|eot_id\|>` (now stripped); rare typo (`refraings`).      |
| `TranslateGemma 3 12B` _(reference only)_ | `tg`     | 1287 ms → **1173 ms** (-9%) | 1155 ms    | 1703 ms    | 1888 ms | 32.2      | **64/65 (98.5%)** | Gemma Terms   | Legacy local preset; v2 eliminated all 3 hallucinations, ~2× slower.                      |
| `Qwen 3.5 9B`                             | `sermon` | 981 ms _(v1 only)_          | 893 ms     | 1581 ms    | 2471 ms | 45.4      | 63/65 (97%)       | Apache-2.0    | Hallucinated Ps 23:2-3 and `[Name]` under v1; slower than Gemma 4 26B-A4B.                |
| `Gemma 4 E4B` _(excluded)_                | `sermon` | 475 ms _(v2 sweep)_         | —          | —          | —       | —         | 63/66 (95.5%)     | Apache-2.0    | Still hallucinated Ps 23:2-3 under v2; excluded from presets.                             |
| **`HY-MT1.5-1.8B`**                       | `hymt`   | **205 ms** _(v1 best)_      | **185 ms** | **320 ms** | 326 ms  | **145.3** | 56/65 (86%)       | Hunyuan Comm. | Exact Tencent `XX<=>XX` (v1) beat v2 (86.4% vs 81.8%); kept untouched.                    |

### Translation Prompt Tuning Takeaways

- **Context trimming & ordering (`8` → `2` lines, `Context` before `Glossary`):** Cut prompt tokens by **58–72%** (`359` → `148` tokens on Gemma 4 26B-A4B, `359` → `100` tokens on Qwen3-4B) and reduced mean latency by **23–31%** with equal or higher accuracy.
- **Anti-hallucination & surname rules:** Explicitly forbidding unstated Scripture verses, citation tags, and `[Name]` brackets, and adding compact surname guidance (`이=Lee, 박=Park, 김=Kim`), eliminated Psalm 23 expansions on Gemma 4 26B-A4B / TranslateGemma 3 12B and fixed `Deaconess Lee` / `Deacon Park`.
- **Background topic framing:** Labeling the sermon topic as `"Background sermon topic (never substitute into verses spoken in the line)"` stopped Qwen3-4B from replacing `Romans 8:28` with `에베소서 2장` in EN→KO.
- **STT typo recovery:** Including concise hints (`보열=precious blood, 회계=repent`) reliably fixed common Korean Whisper homophone errors across both `sermon` and `tg` prompts.
- **Keep `HY-MT1.5` native template:** Modifying Tencent's `XX<=>XX` wording caused `ko-12` to echo Korean untranslated and dropped glossary accuracy from `86.4%` → `81.8%`.

### Issues Found & Fixed During Live Translation Testing

1. **`llama-server 1.2.0` `--chat-template gemma` bug:** Dropped the user message (evaluated only 3 tokens) and emitted Python boilerplate (`0%` glossary). Fixed with an explicit pass-through Gemma Jinja template in `scripts/local-ai.ts` (`0%` → `98.5%`).
2. **Unused vision projector (`mmproj`) downloads:** Added `--no-mmproj` in `scripts/local-ai.ts` to skip auto-loading vision projectors for TranslateGemma and Gemma 4.
3. **External strict-Jinja TranslateGemma language defaults:** Passed `chat_template_kwargs: { source_lang_code, target_lang_code }` in `src/client/lib/host-ai.ts` so both `ko→en` and `en→ko` resolve cleanly instead of defaulting to `en-GB`.
4. **Leaked stop / reasoning tokens:** Extended `stripThinkingTags` in `src/shared/ai.ts` to strip `<|channel>thought...<channel|>`, `<|eot_id|>`, `<|im_end|>`, `<|endofturn|>`, `<|end_of_text|>`, `<end_of_turn>`, `</s>`, and stray leading labels (`Translation:`).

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

# Run the 23-item sermon translation eval suite and compare:
bun run eval-translation --preset gemma4-26b-a4b --out /tmp/eval-gemma4.json --show-all
bun run eval-translation --preset qwen3-4b --out /tmp/eval-qwen3.json --show-all
bun run eval-translation --compare /tmp/eval-gemma4.json /tmp/eval-qwen3.json
```
