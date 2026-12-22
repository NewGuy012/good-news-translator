# KO↔EN Translation Benchmarks

Live benchmarks run on an **Apple M5 Pro (24 GB unified memory)** with `llama-server 1.2.0` (`b13368`, Metal Flash Attention `-fa on`, `-np 1`, `--cache-reuse 256`, `q8_0` KV cache, `--no-mmproj`) using the 23-item sermon evaluation suite (`bun run eval-translation`).

> Browser (WebGPU) model quality follows the same underlying weights/prompts (except `TranslateGemma 3 4B`, which uses the strict structured template in browser mode without glossary/context injection). WebGPU token-per-second timings were not measured separately here.

## Quick Comparison Matrix

| Setup                                  | Best Preset                   | Speed                         | Quality         | RAM / Download | Best For                                                           |
| -------------------------------------- | ----------------------------- | ----------------------------- | --------------- | -------------- | ------------------------------------------------------------------ |
| **Local Server (Best)**                | `gemma4-26b-a4b` _(Default)_  | **~0.58 s/line** _(measured)_ | Best            | ~15 GB RAM     | 24 GB Apple Silicon Mac — sermon-grade KO→EN & EN→KO               |
| **Local Server (Fast / 8–16 GB)**      | `qwen3-4b`                    | **~0.36 s/line** _(measured)_ | Very good       | ~3.5 GB RAM    | 8–16 GB laptops or lowest possible latency                         |
| **Local Server (16 GB KO Specialist)** | `exaone35-7.8b`               | ~0.56 s/line _(measured)_     | Very good       | ~6 GB RAM      | Non-commercial church use on 16 GB Macs (`EXAONE 1.1 - NC`)        |
| **Browser WebGPU (Best)**              | `Intensive` (`Qwen3-4B`)      | Slower than Local Server      | Best in browser | ~4.36 GB total | Zero local server setup with topic, glossary & 2-line context      |
| **Browser WebGPU (Heavy)**             | `Heavy` (`TranslateGemma 4B`) | Moderate                      | Good            | ~4.56 GB total | Dedicated MT (`q4`, no glossary/context injection in browser mode) |
| **Browser WebGPU (Fast / Default)**    | `Moderate` (`HY-MT1.5-1.8B`)  | Fastest local ONNX            | Good            | ~2.70 GB total | Lower-memory laptops; fast dedicated MT with matched glossary      |
| **Browser WebGPU (Zero-Download MT)**  | `Light` (`Chrome Translator`) | Fastest                       | Basic           | ~1.47 GB total | Desktop Chrome 138+ with built-in AI (STT only downloaded)         |

_Browser download totals include `whisper-large-v3-turbo` (~1.47 GB)._

## Full Local Server Benchmark Results

Suite: **20 consecutive KO→EN sermon lines** (shared topic `에베소서 2장 — 구원은 하나님의 은혜`, custom glossary `김목사님 = Pastor Kim`, `은혜교회 = Grace Church`, Scripture quotes, church idioms, omitted-subject lines, and Whisper typos `보열`/`회계`) + **3 EN→KO lines**. All models scored **8/8** on the Korean SOV clause-completion check, **23/23** script clean, and **23/23** format clean after the fixes below.

| Model                      | Prompt   | Mean (v1 → v2)              | p50        | p95        | max     | tok/s     | Glossary          | License       | Notes                                                                                     |
| -------------------------- | -------- | --------------------------- | ---------- | ---------- | ------- | --------- | ----------------- | ------------- | ----------------------------------------------------------------------------------------- |
| **`Gemma 4 26B-A4B MoE`**  | `sermon` | 743 ms → **575 ms** (-23%)  | **527 ms** | **832 ms** | 1006 ms | 58.5      | **65/65 (100%)**  | Apache-2.0    | NIV/ESV cadence, zero hallucinations, exact surnames, fixes `보열`/`회계`, natural EN→KO. |
| **`Qwen3-4B`**             | `sermon` | 522 ms → **362 ms** (-31%)  | **340 ms** | **572 ms** | 657 ms  | **81.6**  | **65/65 (100%)**  | Apache-2.0    | Fastest full-context model (2.5 GB); occasional pronoun slip (`you Himself` on `ko-07`).  |
| **`TranslateGemma 3 4B`**  | `tg`     | 476 ms → **444 ms** (-7%)   | **429 ms** | **611 ms** | 644 ms  | 78.8      | **64/65 (98.5%)** | Gemma Terms   | Clean and fast once Jinja template bug is bypassed; fixes `보열`/`회계`.                  |
| `EXAONE 3.5 7.8B`          | `sermon` | 784 ms → **561 ms** (-28%)  | 518 ms     | 872 ms     | 1020 ms | 52.3      | 63/65 (96.9%)     | EXAONE 1.1-NC | Strong KO↔EN phrasing for 16 GB Macs; slightly slower than Qwen3-4B.                      |
| `Kanana 1.5 8B`            | `sermon` | 859 ms → **619 ms** (-28%)  | 594 ms     | 900 ms     | 1077 ms | 51.3      | 61/65 (93.8%)     | Apache-2.0    | Strong natural EN→KO; leaked `<\|eot_id\|>` (now stripped); rare typo (`refraings`).      |
| `TranslateGemma 3 12B`     | `tg`     | 1287 ms → **1173 ms** (-9%) | 1155 ms    | 1703 ms    | 1888 ms | 32.2      | **64/65 (98.5%)** | Gemma Terms   | v2 eliminated all 3 hallucinations (`(Ephesians 2:8)`, Ps 23:4b, `[Name]`), ~2× slower.   |
| `Qwen 3.5 9B`              | `sermon` | 981 ms _(v1 only)_          | 893 ms     | 1581 ms    | 2471 ms | 45.4      | 63/65 (97%)       | Apache-2.0    | Hallucinated Ps 23:2-3 and `[Name]` under v1; slower than Gemma 4 26B-A4B.                |
| `Gemma 4 E4B` _(excluded)_ | `sermon` | 475 ms _(v2 sweep)_         | —          | —          | —       | —         | 63/66 (95.5%)     | Apache-2.0    | Still hallucinated Ps 23:2-3 under v2; excluded from presets.                             |
| **`HY-MT1.5-1.8B`**        | `hymt`   | **205 ms** _(v1 best)_      | **185 ms** | **320 ms** | 326 ms  | **145.3** | 56/65 (86%)       | Hunyuan Comm. | Exact Tencent `XX<=>XX` (v1) beat v2 (86.4% vs 81.8%); kept untouched.                    |

## Prompt Tuning Takeaways

- **Context trimming & ordering (`8` → `2` lines, `Context` before `Glossary`):** Cut prompt tokens by **58–72%** (`359` → `148` tokens on Gemma 4 26B-A4B, `359` → `100` tokens on Qwen3-4B) and reduced mean latency by **23–31%** with equal or higher accuracy.
- **Anti-hallucination & surname rules:** Explicitly forbidding unstated Scripture verses, citation tags, and `[Name]` brackets, and adding compact surname guidance (`이=Lee, 박=Park, 김=Kim`), eliminated Psalm 23 expansions on Gemma 4 26B-A4B / TranslateGemma 3 12B and fixed `Deaconess Lee` / `Deacon Park`.
- **Background topic framing:** Labeling the sermon topic as `"Background sermon topic (never substitute into verses spoken in the line)"` stopped Qwen3-4B from replacing `Romans 8:28` with `에베소서 2장` in EN→KO.
- **STT typo recovery:** Including concise hints (`보열=precious blood, 회계=repent`) reliably fixed common Korean Whisper homophone errors across both `sermon` and `tg` prompts.
- **Keep `HY-MT1.5` native template:** Modifying Tencent's `XX<=>XX` wording caused `ko-12` to echo Korean untranslated and dropped glossary accuracy from `86.4%` → `81.8%`.

## Issues Found & Fixed During Live Testing

1. **`llama-server 1.2.0` `--chat-template gemma` bug:** Dropped the user message (evaluated only 3 tokens) and emitted Python boilerplate (`0%` glossary). Fixed with an explicit pass-through Gemma Jinja template in `scripts/local-ai.ts` (`0%` → `98.5%`).
2. **Unused vision projector (`mmproj`) downloads:** Added `--no-mmproj` in `scripts/local-ai.ts` to skip auto-loading vision projectors for TranslateGemma and Gemma 4.
3. **External strict-Jinja TranslateGemma language defaults:** Passed `chat_template_kwargs: { source_lang_code, target_lang_code }` in `src/client/lib/host-ai.ts` so both `ko→en` and `en→ko` resolve cleanly instead of defaulting to `en-GB`.
4. **Leaked stop / reasoning tokens:** Extended `stripThinkingTags` in `src/shared/ai.ts` to strip `<|channel>thought...<channel|>`, `<|eot_id|>`, `<|im_end|>`, `<|endofturn|>`, `<|end_of_text|>`, `<end_of_turn>`, `</s>`, and stray leading labels (`Translation:`).

## Reproducing the Benchmarks

```bash
# Start any Local Server preset (defaults to gemma4-26b-a4b):
bun run local-ai
# or: LLM_PRESET=qwen3-4b bun run local-ai

# Run the 23-item sermon eval suite and save JSON results:
bun run eval-translation --preset gemma4-26b-a4b --out /tmp/eval-gemma4.json --show-all
bun run eval-translation --preset qwen3-4b --out /tmp/eval-qwen3.json --show-all

# Print a side-by-side comparison table:
bun run eval-translation --compare /tmp/eval-gemma4.json /tmp/eval-qwen3.json
```
