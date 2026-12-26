# KO↔EN Speech-to-Text & Translation Benchmarks

Measured on an **Apple M5 Pro (24 GB)** with `llama-server 1.2.0` (Metal, `-fa on`, `-np 1`) and **Microsoft Edge WebGPU** (`shader-f16=true`, `@huggingface/transformers@4.4.0-next.2`, `onnxruntime-web 1.31.1`).

> See also: [README](../README.md) · [Architecture](./architecture.md) · [Roadmap](./roadmap.md)

## Quick Comparison

| Setup                        | Models (STT + Translation)                 | Speed (per line)       | Quality   | RAM / Cache    | Best For                                    |
| ---------------------------- | ------------------------------------------ | ---------------------- | --------- | -------------- | ------------------------------------------- |
| **Local Server — Best**      | `cohere-transcribe-2.0` + `gemma4-26b-a4b` | **~0.21 s + ~0.50 s**  | Best      | ~16.7 GB wired | 32 GB+ Mac — lowest latency, full 4-bit MoE |
| **Local Server — Balanced**  | `cohere-transcribe-2.0` + `gemma4-26b-q2`  | **~0.21 s + ~0.45 s**  | Excellent | ~13.7 GB wired | 24 GB Mac — full GPU, ~2.6 GB wired margin  |
| **Local Server — Light**     | `cohere-transcribe-2.0-nano` + `qwen3-4b`  | **~0.08 s + ~0.36 s**  | Very good | ~3.6 GB wired  | 8–16 GB laptops or lowest RAM/latency       |
| **Browser WebGPU — Default** | `Cohere 2.0 Nano` + `Qwen3-4B`             | **~0.21 s + ~0.77 s**¹ | Very good | ~3.3 GB cache  | Zero server setup with topic & glossary     |

¹ Browser cache holds `cohere-transcribe-2.0-nano-ONNX` (`376.1 MB`) + `Qwen3-4B-Instruct-2507-ONNX` (`2,898.7 MB`) + `silero-vad` (`2.2 MB`) ≈ **3.28 GB** on disk (`5.45 s` warm 3-worker reload).

## Key Takeaways

- **End-to-end pause-to-caption:** **~1.4 s** on Local Server Best (`0.7 s` VAD + `0.21 s` STT + `0.50 s` MT) and **~1.4 s** on Local Server Balanced (`0.7 s` + `0.21 s` + `0.45 s`), vs **~1.7 s** on Browser WebGPU (`0.7 s` + `0.21 s` + `0.77 s` — down from `~2.5–3.1 s` before P1 & P2!).
- **P1 Browser STT win:** Switching `Whisper Turbo` → `Cohere 2.0 Nano` (`q4f16`, `transcript_mode: "clean"`) cut STT latency **3.25×** (`686 → 211 ms`), shrank disk cache by **~1.1 GB** (`4,193 MiB → 3,282 MB`), cut 3-worker steady `phys_footprint` **−31%** (`16,292 → 11,271 MB`), and improved harsh-noise CER (`8.86% → 5.06%` fast / `3.43%` full).
- **P2 Translation + KV-cache win:** Dynamic Korean surname+title matching (36 surnames × 17 titles) and leaner static rules cut prompt tokens **~21–24%** (`390 → 312` avg, `428 → 332` KO→EN). `Gemma 4 26B-A4B` hit **`288/288 (100.0%)`**, and `Qwen3-4B` jumped `church-title` **`0% → 100%`** (`96.5%` Local, `95.8%` WebGPU, `100%` EN→KO). Static `system`-prompt KV-cache reuse in `translate.worker.ts` cut WebGPU TTFT **−53%** (`641 → 299 ms`, `652 → 147 ms` warm single-line) and mean latency **−31%** (`1,106 → 765 ms`) with `0/96` transcript diffs.
- **Supertonic 3 Booth Voice (`steps=5`, M5 Pro 24 GB):**
  - **Local Server (`scripts/supertonic-tts.ts`):** Default CPU (`threads=0`): `838 ms` EN / `914 ms` KO (`537 MB` RSS, `0` wired). Tuned CPU (`intraOpNumThreads=4, inter=1`): `742 ms` EN / `827 ms` KO (`529 MB` RSS). **Hybrid WebGPU (`TTS_DEVICE=auto`, `vector_estimator` on WebGPU):** `127 ms` EN / `104 ms` med (`~5–6.6×` faster, `885 MB` RSS, **`+426 MB` wired**). Under concurrent `balanced` STT + LLM + 2 TTS requests: **`16.82 / 19.585 GB` wired (`+2.77 GB` headroom, `14.14 GB` AI delta)**, EN `347 ms` (`20.4 KB` `.m4a`), KO `458 ms` total wall (`22.6 KB` `.m4a`, overlapped `afconvert`).
  - **Browser WebGPU (`tts.worker.ts`, Edge 4-worker stack):** Lazy-loads after STT + LLM finish (`~10.5 s` cold download + init + warmup; **`13.79–14.01 GB` total 4-worker `phys_footprint`**). Encodes native `44.1 kHz` mono AAC-LC `.m4a` via WebCodecs (`32 kbps` — `196 ms` / `18.4 KB` for `4.18 s` EN, `287 ms` / `32.4 KB` for `7.73 s` KO; automatic `16/12 kHz` WAV fallback). Live `translate.worker` streaming (`TextStreamer`): `545 ms` total / `419 ms` TTFT (`6` deltas).
- **Policy:** No model fine-tuning — quality gains focus on prompt tuning, inference tuning, and off-the-shelf model upgrades (see [Roadmap](./roadmap.md)).
- **Earlier shipped tuning wins:**
  - `--swa-full` raised KV-cache hits (`52% → 68%` on Gemma 4) and cut prefill **46–67%**.
  - `silenceHangMs` lowered `900 → 700 ms` (−172 ms lag, `0` spurious chunks); real **Silero VAD** fixed a 404 fallback in Browser mode.
  - Conservative church-term cleanup (`보열→보혈`, `회계→회개`, `교재→교제`) hit **0 / 101** false positives on real speech.
  - Best runtime settings: `MAX_CONTEXT_SEGMENTS = 1`, `temperature = 0.15` on Local Server (greedy `do_sample: false` on Browser WebGPU), `q8_0` KV cache, `computeMaxTranslationTokens` (64–384), plus `-c 2048` + `--cache-ram 256` on LLM and `q8_0` KV + `--cache-ram 0` on Cohere STT (−350 MB RSS; `-bs` backend sampling was slower on Apple Silicon unified memory).

## Test Suites

- **STT (`eval-stt`):** 207 deterministic 16 kHz clips (`22.4 min`; 72-clip `--profile fast`): 46 sermon lines, 36 sanctuary acoustics clips (moderate/harsh/organ), 101 real human clips (`zeroth-korean`, `KSS`, `LibriSpeech`, `People's Speech`), 16 edge cases, and 8 long-form clauses.
- **Translation (`eval-translation`):** 96 items — **48 Dev** + **48 unseen Holdout** (67 KO→EN, 29 EN→KO), scored by deterministic checks, `chrF++`, latency, and blind LLM judges.

---

## Speech-to-Text Results (`v4`)

### Local Server (207 Clips, Active Cohere-Only Presets)

| Model / Quant                              | Size     | Mean (p95)               | RTFx           |   Serm KO |   Serm EN | Terms       | Noisy Mod/Harsh/Org/EN            |   Real KO |   Real EN | Silence | Short   |
| ------------------------------------------ | -------- | ------------------------ | -------------- | --------: | --------: | ----------- | --------------------------------- | --------: | --------: | ------- | ------- |
| **`Cohere Transcribe 2.0` (`Q8_0`, Def.)** | ~2.15 GB | **209–243 ms** (434–517) | **26.7–31.0×** | **3.58%** | **3.05%** | **140/146** | **2.30% / 0.00% / 0.00%** / 3.78% | **1.48%** | **6.42%** | **8/8** | **7/8** |
| **`Cohere 2.0 Nano` (`Q8_0`, Fast)**       | ~451 MB  | **81 ms** (141 ms)       | **79.8×**      |     4.53% | **3.05%** | 139/146     | 4.35% / 3.43% / 1.67% / 4.32%     | **1.28%** |     6.64% | 6/8     | 6/8     |

_Under concurrent `Gemma 4 26B-A4B` decode, `Cohere 2.0 Q8_0` ran 249 ms mean (+15 ms vs idle). All active presets hit 100% sentence punctuation and 0/101 false-positive fixes. Note: raw KO CER counts written-out numbers and transliterations; `Real EN` includes spontaneous speech fillers._

### Browser WebGPU (Edge, 72-Clip `fast`)

| Model / Dtype                                               |    Download |       Load | Mean (p95)       |      RTFx |   Serm KO | Serm EN | Terms     | Noisy Mod/Harsh/Org/EN              |   Real KO | Real EN |
| ----------------------------------------------------------- | ----------: | ---------: | ---------------- | --------: | --------: | ------: | --------- | ----------------------------------- | --------: | ------: |
| **`Cohere 2.0 Nano` (`q4f16`, `clean`, Def.)**              | **~376 MB** | **11.3 s** | **211 ms** (446) | **28.2×** |     5.13% |   6.45% | 61/68     | 5.88%/5.06%/**0.00%**/1.67%         |     1.89% |   4.62% |
| `Cohere Transcribe 2.0` (`q4f16`, _`4.4.0-next.2` sandbox_) |    ~1.62 GB |     44.2 s | 388 ms (762)     |     15.3× |     4.70% |   5.65% | 63/68     | 3.27%/**0.00%**/**0.00%**/**0.00%** |     1.68% |   4.62% |
| `Whisper Turbo` (`fp16`+`q4f16`, _removed `v3` baseline_)   |    ~1.47 GB |     30.2 s | 686 ms (881)     |      8.4× | **2.78%** |   4.03% | **66/68** | 3.27%/8.86%/1.61%/**0.00%**         | **0.00%** |   4.62% |

_`Cohere 2.0 Nano` runs on pinned `@huggingface/transformers@4.4.0-next.2` (`onnxruntime-web 1.31.1`, `transcript_mode: "clean"`, `--post-correct`) with `0` console warnings/errors, `4/4` silence, `3/3` short, and `100%` punctuation. Higher raw KO CER is mainly written-out verse numbers (`2장 4절` → `두 장 사 절`)._

<details>
<summary>Cohere 2.0 WebGPU sandbox: 207-clip full, <code>q4</code> fallback, <code>clean</code> mode, and stability checks</summary>

| Run (`4.4.0-next.2` Edge WebGPU)     | Clips | Cache / Load      | Mean (p95)       |  RTFx | Serm KO / EN  | Terms   | Noisy Mod/Harsh/Org/EN                | Real KO / EN  | Sil / Short       |
| ------------------------------------ | ----: | ----------------- | ---------------- | ----: | ------------- | ------- | ------------------------------------- | ------------- | ----------------- |
| `Nano` (`q4f16`, `full`)             |   207 | ~376 MB / 13.1 s  | **224 ms** (457) | 28.9× | 4.81% / 3.44% | 138/146 | 4.60% / 3.43% / 2.08% / 3.78%         | 1.48% / 7.52% | **8/8** / 6/8     |
| `Cohere 2.0` (`q4f16`, `full`)       |   207 | ~1.62 GB / 42.6 s | 420 ms (822)     | 15.4× | 4.81% / 3.05% | 139/146 | 3.07% / **0.00%** / **0.00%** / 3.78% | 1.53% / 6.42% | **8/8** / **7/8** |
| `Nano` (`q4`, `fast` fallback)       |    72 | ~544 MB / 13.7 s  | 214 ms (425)     | 27.6× | 5.13% / 6.45% | 61/68   | 5.88% / 5.06% / 0.00% / 1.67%         | 1.89% / 3.85% | 4/4 / 3/3         |
| `Cohere 2.0` (`q4`, `fast` fallback) |    72 | ~2.29 GB / 54.7 s | 430 ms (859)     | 13.8× | 4.70% / 5.65% | 63/68   | 3.27% / 0.00% / 0.00% / 0.00%         | 1.68% / 4.62% | 4/4 / 3/3         |
| `Nano` (`q4f16`, `clean` mode)       |    72 | warm / 13.0 s     | 213 ms (432)     | 27.8× | 5.13% / 6.45% | 61/68   | 5.88% / 5.06% / 0.00% / 1.67%         | 1.89% / 4.62% | 4/4 / 3/3         |
| `Cohere 2.0` (`q4f16`, `clean` mode) |    72 | warm / 51.6 s     | 387 ms (765)     | 15.3× | 4.70% / 5.65% | 63/68   | 3.27% / 0.00% / 0.00% / 0.00%         | 1.68% / 4.62% | 4/4 / 3/3         |

- **`q4f16` vs `q4`:** `0/72` transcript diffs on `Cohere 2.0` and `1/72` on `Nano` (`real-en-p01`); `q4f16` is 30% smaller and faster when `shader-f16` is available.
- **`transcript_mode: 'clean'` A/B:** Identical `2/72` diffs on both models — removed repeated `"and"` (`real-en-o03`) and filler `"you know,"` (`real-en-p02`) with `0 ms` overhead and `0` KO/sermon regressions.
- **Warm-cache reload & 2-shard check:** `Nano` cached `12` files (`376.1 MB`, `3.1 s` warm load, `match=true`); `Cohere 2.0` cached `13` files (`1,620.3 MB`, both `encoder_model_q4f16.onnx_data` and `_data_1` shards, `10.8 s` warm load, `match=true`).
- **207-clip drift & JS heap:** `Nano` `ko-01: 265 → 205 ms`, `en-01: 131 → 127 ms` (`326.6 MB` load peak → `51–96 MB` steady); `Cohere 2.0` `ko-01: 464 → 412 ms`, `en-01: 257 → 246 ms` (**`1,480.1 MB` transient load peak** → `61–79 MB` steady; `2,077.8 MB` for `q4`). Both hit `textMatches=true` and `0` warnings/errors. Not yet tested: `Qwen3-4B` co-residence, 60–90 min GPU VRAM soak, and Chrome/Safari WebGPU.

</details>

<details>
<summary>Full STT sweeps, rejected models, and streaming VAD lag</summary>

| Model / Quant                                | Engine         | Size     | Mean (p95)   | Serm KO | Serm EN | Terms   | Long KO/EN    |
| -------------------------------------------- | -------------- | -------- | ------------ | ------: | ------: | ------- | ------------- |
| `Cohere Transcribe 2.0` (`BF16`)             | `llama-server` | ~4.0 GB  | 219 ms (457) |   3.77% |   3.05% | 138/146 | 0.21% / 2.22% |
| `Cohere Transcribe 2.0` (`Q4_K_M`)           | `llama-server` | ~2.09 GB | 232 ms (471) |   3.77% |   3.05% | 138/146 | 0.21% / 2.22% |
| `Cohere 2.0 Nano` (`BF16`)                   | `llama-server` | ~846 MB  | 87 ms (159)  |   4.53% |   3.44% | 138/146 | 0.21% / 2.96% |
| `Cohere 2.0 Nano` (`Q4_K_M`)                 | `llama-server` | ~418 MB  | 82 ms (142)  |   4.91% |   3.44% | 138/146 | 0.21% / 2.96% |
| `Whisper v3 Turbo` (`q5_0` + VAD, _v2 base_) | `whisper-srv`  | ~574 MB  | 339 ms (434) |   4.72% |   3.44% | 135/146 | 2.08% / 0.74% |
| `Whisper v3 Turbo` (`q8_0` + VAD, _v2 base_) | `whisper-srv`  | ~874 MB  | 327 ms (416) |   5.09% |   3.44% | 133/146 | 1.87% / 0.74% |
| `Whisper Large v3` (`q5_0` + VAD, _v2 base_) | `whisper-srv`  | ~1.08 GB | 595 ms (948) |   4.15% |   2.67% | 137/146 | 0.62% / 1.48% |
| `Whisper Turbo` (`fp16`+`fp16`, WebGPU)      | Edge WebGPU    | ~1.62 GB | 731 ms (982) |   2.78% |   4.03% | 64/68   | —             |

**Rejected models & flags (`--profile fast`):**

- `Qwen3-ASR 1.7B`: weak harsh noise (`8.86%` KO / `16.67%` EN) and emitted `嗯。` on silence.
- `LFM3-Omni 2B`: poor Korean (`31.65%` harsh CER, `1/4` silence clean).
- `VibeVoice-ASR`: slow (`1.1 s` mean), JSON output, `48.85%` real KO CER.
- `Voxtral-Mini-4B-Realtime`: `HTTP 501` in `llama.cpp 1.2.0` (streaming-only).
- Whisper `-ac 1024/768/512`: dropped/truncated long clips.
- Cohere `--normalize` / `--prompt-mode app`: regressed real KO; Cohere ignores `prompt` (0 diffs / 207 clips).
- `lite-whisper-large-v3-turbo-*-ONNX`: missing `generation_config.json` token IDs.
- `onnx-community/whisper-small` (WebGPU `q4`+`q4` ~285 MB / `fp16`+`q4` ~390 MB): `7.26%` Serm KO CER (`13.7–14.4%` moderate noise, `6.1–7.8%` real KO), mangled church terms (`에베소서→앱에서서`, `믿음→리듬`), and `2/4` silence clean (`whisper-small-ONNX` fails in `transformers@4.3.2` with missing `cache_position`).

**Streaming `silenceHangMs` (`Silero VAD → Cohere 2.0 Q8_0`, 0 spurious chunks):**

| Hang                | `ko-clean` | `ko-noisy` | `ko-runon` | `en-sanctuary` |    Avg Lag |
| ------------------- | ---------: | ---------: | ---------: | -------------: | ---------: |
| `900 ms`            |      0.00% |      0.00% |      0.53% |          5.17% |   1,027 ms |
| **`700 ms` (def.)** |  **0.00%** |  **0.00%** |  **0.53%** |      **5.17%** | **855 ms** |
| `650 ms`            |      0.00% |      0.00% |      0.53% |          5.17% |     804 ms |
| `550 ms`            |      0.00% |      0.00% |      0.53% |          5.17% |     699 ms |

</details>

---

## Translation Results (`v4`, 96 Items)

M5 Pro latency targets: **Default ≤ 600 ms mean / ≤ 1,000 ms p95** · **Fast ≤ 400 ms mean / ≤ 700 ms p95**.

### Local Server (96 Items × 3 Runs, Active Presets)

| Model / Quant                                | Runs | Mean (v3 → v4)          | p95        | Prefill        | Cache | tok/s |   Dev Pass | HO chrF++ |    HO Pass |      Gloss |      EN→KO |
| -------------------------------------------- | ---: | ----------------------- | ---------- | -------------- | ----: | ----: | ---------: | --------: | ---------: | ---------: | ---------: |
| **`Gemma 4 26B-A4B`** (`UD-IQ4_XS`, Default) |    3 | 497 → **503 ms**        | **773 ms** | 110 → 113 ms   |   67% |  58.7 | **100.0%** |  **72.9** | **100.0%** | **100.0%** | **100.0%** |
| **`Qwen3-4B`** (`Q4_K_M`, Fast)              |    3 | 410 → **363 ms** (−11%) | **575 ms** | 98 → **83 ms** |   66% |  82.7 |  **98.6%** |  **57.8** |  **94.4%** |  **99.1%** | **100.0%** |

_Dynamic surname+title matching and tighter rules cut average prompt tokens from `~390 → ~312` (`KO→EN`: `428 → 329–332`, `−23%`). `Gemma 4 26B-A4B` scored **`288/288 (100.0%)`** across every category, split, glossary check, and register check. `Qwen3-4B` jumped `church-title` **`0% → 100%` (`9/9`)**, `scripture-quote` **`93% → 100%` (`42/42`)**, and `stt-noise` **`86% → 90%` (`19/21`)** while keeping `EN→KO` at `87/87 (100.0%)`._

### Browser WebGPU (`Default`: `Cohere 2.0 Nano` + `Qwen3-4B`, Edge 159, `4.4.0-next.2`)

Real bundled production workers (`vad.worker`, `stt.worker`, `translate.worker`) resident together with static `system`-prompt KV-cache reuse (**3.28 GB** cached, **`5.45 s` warm reload**, **`13,931 MB` peak / `11,271 MB` steady** `phys_footprint`, **0 warnings / 0 errors / 0 `device.lost`**):

| Slice       |   n | Mean ms | p95 ms | TTFT mean¹ |   chrF++ |   Det-Pass |      Gloss | Hall-Free |
| ----------- | --: | ------: | -----: | ---------: | -------: | ---------: | ---------: | --------: |
| **Overall** |  96 | **765** |  1,146 | **299 ms** | **60.2** |  **95.8%** |  **98.5%** |     99.0% |
| Dev         |  48 |     743 |  1,185 |     302 ms |     63.5 |      95.8% |      98.5% |    100.0% |
| Holdout     |  48 |     786 |  1,136 |     295 ms |     56.9 |      95.8% |      98.5% |     97.9% |
| KO→EN       |  67 |     717 |  1,109 |     305 ms |     68.0 |      94.0% |      97.8% |     98.5% |
| EN→KO       |  29 |     875 |  1,252 |     283 ms |     42.1 | **100.0%** | **100.0%** |    100.0% |

¹ TTFT measured on the standalone Gate 2B probe (`641 → 299 ms` avg, `652 → 147 ms` warm single-line, `0/96` transcript diffs vs no-cache generation, flat 100-turn footprint `12,863 → 12,923 MB`).

- **Concurrent `2 s` interim STT + MT contention:** KO `524 + 1,177 ms` (`+2%` MT vs `1,152 ms` sequential; down from `1,251 + 1,685 ms` on Whisper Turbo), EN `549 + 617 ms`.
- **KV invalidation (`Alpha → Beta → Alpha`):** `match=true` (`"Today's message is grace."` with clean EN→KO switch in between).
- **E2E `Cohere 2.0 Nano → Qwen3-4B` verse-number check:** `ko-03` → `Ephesians 2:8-9`, `ko-13` → `Romans 8:28`, `ko-14` (`요한복음 세 장 십육 절`) → `John 3:16`, `ko-21` (`하박국 두 장 사절`) → `Habakkuk 2:4`; `ko-22` spelled out `"third chapter, seventeenth verse"` and multi-verse `ko-23` (`다섯 장 십육 절에서 십팔 절... 세 장 이십이 절`) mis-grouped `"chapters 5 to 16, verses 18"` / `"chapters 3 to 22"` (note: `예레미야에가` was auto-fixed to `예레미야애가`).
- **10-minute continuous 3-worker Edge WebGPU soak (Gate 4):** `557` full `VAD → STT → post-correct → MT` iterations (`ko-01/03/13/14/18`, `en-01/02/08`): `0` warnings, `0` errors, `0` `device.lost`, `ok=true` at every 60 s sample, flat `phys_footprint` (`13,481 MB` at 2 min → `13,569 MB` at 10 min, `+0.65%`; initial warm-load spike `17,590 MB` settled immediately), JS heap `11.6 → 8.6 MB`.

**P2 Browser WebGPU model-watch screening (96 items, `q4f16`, text-only, `4.4.0-next.2`):**

| Model (`q4f16`)                           |      Cache | Steady FP | Mean (p95)      |   TTFT |         Pass (HO) |      EN→KO |     Gloss | Verdict                                                                 |
| ----------------------------------------- | ---------: | --------: | --------------- | -----: | ----------------: | ---------: | --------: | ----------------------------------------------------------------------- |
| **`Qwen3-4B-Instruct-2507`** (+ KV reuse) | `2,899 MB` | 12,196 MB | **765 (1,138)** | 299 ms | **95.8% (95.8%)** | **100.0%** | **98.5%** | **Kept** (best quality, EN→KO, and formatting)                          |
| `Qwen3.5-4B-ONNX-OPT` (no KV)             | `2,821 MB` |  6,966 MB | 1,048 (1,381)   | 522 ms |     85.4% (83.3%) |      75.9% |     92.4% | Rejected — spaced Korean refs (`8 장 28 절`), dropped `3층`, slower     |
| `gemma-4-E2B-it-ONNX` (no KV)             | `3,131 MB` |  8,581 MB | **614 (885)**   | 263 ms |     84.4% (81.3%) |      82.8% |     93.5% | Rejected — leaked prior context on `en-01`, spelled out digits & verses |

<details>
<summary>Historical `v3` translation sweep &amp; previous `4.3.2` Browser WebGPU baseline</summary>

| Model / Quant                                   | Runs | Mean (v2 → v3)      | p95  | Prefill   | Cache  | tok/s | Dev Pass | HO chrF++ | HO Pass | Gloss |  Judge Avg¹ |
| ----------------------------------------------- | ---: | ------------------- | ---- | --------- | ------ | ----- | -------: | --------: | ------: | ----: | ----------: |
| `Gemma 4 26B-A4B` (`UD-IQ4_XS`, `v3`)           |    3 | 594 → 497 ms (−16%) | 789  | 204 → 110 | 52→68% | 59.0  |    97.9% |      73.2 |  100.0% | 99.6% | 4.93 / 4.96 |
| `Qwen3-4B` (`Q4_K_M`, `v3`)                     |    3 | 389 → 410 ms²       | 618  | 110 → 98  | 58→68% | 74.0² |    93.8% |      56.2 |   91.0% | 96.6% | 4.39 / 4.49 |
| `Qwen 3.5 9B` (`Q4_K_M`, _removed_)             |    2 | 732 → 738 ms        | 1082 | 258 → 217 | 53→62% | 42.6  |    87.5% |      64.4 |   89.6% | 93.2% | 4.70 / 4.80 |
| `HY-MT1.5-1.8B` (`Q4_K_M`, _removed_)           |    3 | 202 → 199 ms        | 321  | 33 → 17   | 19→71% | 142.3 |    70.8% |      53.1 |   68.8% | 85.8% | 4.49 / 4.59 |
| `TranslateGemma 3 4B` (`Q4_K_M`, _removed_)     |    3 | 468 → 370 ms        | 591  | 154 → 51  | 1→73%  | 73.6  |    73.6% |      54.2 |   84.0% | 91.9% |           — |
| `TranslateGemma 3 12B` (`i1-Q4_K_M`, _removed_) |    2 | 1260 → 973 ms       | 1528 | 507 → 176 | 1→66%  | 29.7  |    90.6% |      62.4 |   87.5% | 96.0% |           — |
| `LFM2.5-24B-A2B` (`Q4_K_M`, _excluded_)         |    1 | 2198 ms             | 3945 | 303 ms    | 28%    | 108.4 |    18.8% |      28.2 |   25.0% | 70.3% |           — |

¹ Blind Holdout 1–5 avg scored by `gemma4-26b-a4b` / `qwen35-9b`. ² Previous `4.3.2` Browser WebGPU baseline (`Whisper Turbo` + `Qwen3-4B`, no KV reuse): `4,193 MiB` cache, `19,193 MB` peak / `16,292 MB` steady footprint, `1,142 ms` mean / `1,575 ms` p95 / `672 ms` TTFT, `91.7%` Det-Pass, `56.3` HO `chrF++`, `95.8%` gloss, `96.6%` EN→KO, `1,251 + 1,685 ms` contention.

</details>

<details>
<summary>Quantization sweeps, per-category accuracy, and WebGPU GPU contention</summary>

**Quantization winners:**

| Model / Quant               | Size     | Mean ms |  p95 ms |    tok/s |                Det-Pass | Notes                                 |
| --------------------------- | -------- | ------: | ------: | -------: | ----------------------: | ------------------------------------- |
| **`Gemma 4 26B UD-IQ4_XS`** | 13.60 GB | **497** | **789** | **59.0** | **99.0%** (HO **100%**) | Fastest, smallest; default.           |
| `Gemma 4 26B UD-IQ4_NL`     | 13.61 GB |     522 |     821 |     55.9 |         99.0% (HO 100%) | Tied accuracy, slower.                |
| `Gemma 4 26B MXFP4_MOE`     | 16.55 GB |     547 |     847 |     53.9 |        97.9% (HO 99.3%) | +3 GB, slower, lower Holdout.         |
| **`Qwen3-4B Q4_K_M`**       | 2.50 GB  | **349** | **544** | **80.2** |         **93.8%** (DEV) | Fits ≤400 ms budget; matches WebGPU.  |
| `Qwen3-4B Q6_K`             | 3.31 GB  |     411 |     687 |     66.5 |             93.8% (DEV) | Over budget, identical errors.        |
| `Qwen3-4B Q8_0`             | 4.28 GB  |     477 |     797 |     54.9 |             91.7% (DEV) | Slower — 4B capacity, not quant loss. |

**Per-category Det-Pass % (`v3`):**

| Category             | `gemma4-26b` | `qwen3-4b` | `qwen35-9b` | `hymt-1.8b` |  `tg-4b` | `tg-12b` |
| -------------------- | -----------: | ---------: | ----------: | ----------: | -------: | -------: |
| announcement-numbers |     **100%** |   **100%** |         71% |         76% | **100%** | **100%** |
| church-idiom         |     **100%** |        94% |    **100%** |         61% |      73% |      76% |
| church-title         |     **100%** |     **0%** |         67% |      **0%** |      67% |      67% |
| code-switch          |     **100%** |   **100%** |    **100%** |    **100%** |      75% | **100%** |
| cold-no-context      |     **100%** |   **100%** |    **100%** |    **100%** | **100%** | **100%** |
| custom-glossary      |     **100%** |   **100%** |         80% |         80% |      80% | **100%** |
| greeting             |     **100%** |   **100%** |    **100%** |         25% |      50% | **100%** |
| mid-clause-fragment  |     **100%** |   **100%** |    **100%** |    **100%** | **100%** | **100%** |
| prayer-register      |     **100%** |   **100%** |    **100%** |         60% |      80% |      90% |
| pro-drop             |     **100%** |        83% |    **100%** |         79% |      75% |      88% |
| scripture-quote      |     **100%** |        93% |         64% |         64% |      81% |      71% |
| short-trap           |     **100%** |   **100%** |    **100%** |    **100%** |      88% | **100%** |
| sov-complex          |     **100%** |   **100%** |         83% |         67% |      50% | **100%** |
| stt-noise            |          86% |        86% |         86% |         57% |      86% | **100%** |

**WebGPU concurrent STT + MT contention:**

| Scenario                  | Solo → Concurrent STT    | Solo → Concurrent MT      |     Wall |
| ------------------------- | ------------------------ | ------------------------- | -------: |
| KO 2 s interim + long MT  | `1,280*` → `1,143 ms`    | `994` → `1,221 ms` (+23%) | 1,221 ms |
| KO full 7.3 s + long MT   | `1,280*` → `1,327 ms`    | `994` → `1,250 ms` (+26%) | 1,327 ms |
| EN 2 s interim + short MT | `652` → `1,034–1,050 ms` | `545–561` → `941–955 ms`  | 1,050 ms |
| EN full 4.2 s + short MT  | `652` → `1,077–1,080 ms` | `545–561` → `958–984 ms`  | 1,080 ms |

_\*First-clip STT included shader compile; steady 5–7 s KO clips ran `692–722 ms` solo._

</details>

<details>
<summary>Smartphone / Light WebGPU preset investigation (sub-4B ONNX &amp; unified memory)</summary>

Investigated whether a smaller Browser WebGPU preset (`@huggingface/transformers@4.3.2`, Edge `q4f16`) could run on smartphones as an emergency AV-booth fallback.

**Sub-4B WebGPU translation sweep (96 items; `enable_thinking: false` via `tokenizer_encode_kwargs` where supported):**

| Model (`q4f16`)                   | Packaging / Disk     |    Mean (p95) | TTFT / Decode | tok/s | KO→EN chrF++ | HO chrF++ | Det-Pass (HO)     |     Gloss | Hall-Free | Notes                                                 |
| --------------------------------- | -------------------- | ------------: | ------------: | ----: | -----------: | --------: | ----------------- | --------: | --------: | ----------------------------------------------------- |
| `Qwen3-4B-Instruct-2507` _(Def.)_ | `EXT_DATA` 2,756 MB  |  1,142 (1575) |  672 / 471 ms |  49.7 |     **66.0** |  **56.3** | **91.7% (91.7%)** | **95.8%** |     99.0% | Shipped Browser default.                              |
| `Qwen3.5-2B-ONNX-OPT`             | `EXT_DATA` 1,318 MB¹ | **585** (879) |  248 / 337 ms |  73.7 |         54.0 |      45.5 | 59.4% (60.4%)     |     78.3% |  **100%** | Best sub-4B (`84.2%` KO→EN gloss); weak EN→KO/titles. |
| `LFM2.5-1.2B-Instruct-ONNX`       | `EXT_DATA` 725 MB    |     382 (565) |  208 / 174 ms | 172.9 |         39.9 |      36.0 | 30.2% (31.3%)     |     49.4% |  **100%** | `40%` required numbers; hallucinated verses.          |
| `Qwen3-0.6B-ONNX-OPT`             | `EXT_DATA` 339 MB    | **231** (402) |   95 / 136 ms | 162.2 |         35.1 |      28.1 | 41.7% (45.8%)     |     57.0% |  **100%** | Distorted sermon theology; `13.2` EN→KO `chrF++`.     |
| `gemma-3-1b-it-ONNX-GQA`          | `EXT_DATA` 728 MB    |  1,289 (2352) | 248 / 1042 ms |  93.6 |            — |      17.0 | 4.2% (6.3%)       |     28.1% |     95.8% | Copied Korean source / looped glossary prompt.        |
| `Llama-3.2-1B-Instruct-ONNX`      | `EXT_DATA` 1,039 MB  |    928 (1661) |  299 / 629 ms | 125.8 |            — |      12.7 | 6.3% (4.2%)       |     18.3% |  **100%** | Hallucinated John 3:16 &amp; EN→KO syllable loops.    |

¹ Text-only sessions (`embed_tokens` 280 MB + `decoder_model_merged` 1,038 MB; `vision_encoder` skipped).

**Additional 12-item screens &amp; packaging/licensing traps:**

- **Monolithic `.onnx` WASM32 ceiling:** Exports between ~1.1 and 1.99 GB without external `.onnx_data` overflow 32-bit WASM protobuf deserialization — `onnx-community/Qwen3-1.7B-ONNX` (`1,360 MB` single `.onnx`) threw `ERROR_CODE: 6, std::bad_alloc`, and `Qwen2.5-1.5B-Instruct` (`1,165 MB` single `.onnx`) hit `9.7 GB` footprint with `0/12` pass (`"!!!"` loops).
- **Unoptimized `Qwen3.5` ONNX prefill:** `Qwen3.5-2B-ONNX` (non-`-OPT`) ran `8,093 ms` TTFT (`8.45 s` mean) vs `248 ms` TTFT on graph-optimized `Qwen3.5-2B-ONNX-OPT` (32× faster prefill).
- **Other screened models (`12` items):** `Qwen3.5-0.8B-Text-ONNX` (`448 MB`, `1/12` pass, `4.7 chrF++`), `SmolLM3-3B-ONNX` (`2,026 MB`, `1/12` pass, `9.5 GB` footprint), and `LFM2.5-2.6B-ONNX` (`1,463 MB`, `0/12` pass).
- **License block:** `HY-MT1.5-1.8B` (`License.txt`) explicitly excludes South Korea, the EU, and the UK.

**3-worker (`Silero VAD` + `STT` + `MT`) Apple Silicon unified memory (`/usr/bin/footprint`, `gpu + tab`):**

| 3-Worker Stack                                                  | Disk Weights | Peak Load (`gpu + tab`) | Steady (`gpu` + `tab` = Total)        | Sequential (`STT + MT`) | Concurrent (`2 s Interim + MT`) |
| --------------------------------------------------------------- | -----------: | ----------------------: | ------------------------------------- | ----------------------- | ------------------------------- |
| **Desktop `Default`** (`Whisper Turbo fp16/q4f16` + `Qwen3-4B`) |     4,156 MB |               19,193 MB | `8,433 + 7,859` = **16,292 MB**       | `679 + 1,066 ms`        | `1,251 + 1,685 ms` (`+37%` MT)  |
| **Balanced Light** (`Whisper Turbo q4f16` + `Qwen3.5-2B-OPT`)   |     1,856 MB |                7,040 MB | `3,895 + 2,628` = **6,523 MB** (−60%) | `680 + 541 ms`          | `771 + 1,159 ms` (`+114%` MT)   |
| **Ultra-Light** (`Whisper Small q4` + `Qwen3-0.6B-OPT`)         |       624 MB |                5,189 MB | `2,356 + 3,093` = **5,449 MB** (−67%) | `485 + 216 ms`          | `387 + 463 ms` (`+114%` MT)     |

_Verdict (not shipped):_ `onnxruntime-web` keeps weights in non-shrinking 32-bit WASM linear memory **plus** WebGPU `GPUBuffer`s (`~3.5–3.9×` disk size). Desktop/Android swap or `zram` compresses the idle WASM pages (`ps` RSS ~4.3 GB on `Default`), but swapless iOS Safari enforces `phys_footprint` (`~1.5–2.5 GB` Jetsam tab cap), so even a `624 MB` pair (`5.2–5.4 GB` footprint) risks silent iPhone tab kills while sub-4B models drop sermon accuracy.

</details>

---

## 24 GB Wired-Memory & Gemma 4 Quantization Sweep

On 24 GB Apple Silicon Macs (`hw.memsize = 24 GiB`), macOS caps user wired memory at **`vm.global_user_wire_limit = 19.585 GB`** (`18.24 GiB`). The previous default (`UD-IQ4_XS` + GPU `Cohere 2.0`) wired **16.71 GB** on top of `~3.2 GB` OS/browser baseline (**−0.40 GB** headroom under concurrent load), triggering `coreaudiod` `mlock` `errno 35` (`AUDIO_RENDERER_ERROR` in Edge).

Initial screening targeted `≥ 4.0 GB` free wired headroom, `≥ 97.0%` Det-Pass, `≥ 65.0` Holdout `chrF++`, and `≤ 600 ms` mean MT; **`balanced`** was then locked to **`q2kxl + full-gpu`** to keep both models fully on GPU (`209 ms` STT, `~1.4 s` E2E, `~3.0 GB` lower wired usage than `best`, `+2.63 GB` headroom at `3.25 GB` baseline).

### Translation Candidates (96 Items; Finalists × 3 Runs)

| Candidate                                        | File Size | Runs | Mean / p95 ms |    tok/s |   Dev Pass | HO chrF++ |   HO Pass |     Gloss |      Hall / Reg |  Wired Delta |
| ------------------------------------------------ | --------: | ---: | ------------: | -------: | ---------: | --------: | --------: | --------: | --------------: | -----------: |
| **`gemma4-26b-a4b-q2` (`UD-Q2_K_XL`, Balanced)** |  10.55 GB |    3 | **445 / 672** | **68.3** | **100.0%** |  **71.5** | **97.9%** | **99.6%** | **100% / 100%** | **11.44 GB** |
| `gemma4-26b-a4b` (`UD-IQ3_S`)                    |  11.29 GB |    3 |     510 / 788 |     59.1 | **100.0%** |  **73.7** | **97.9%** | **99.6%** | **100% / 100%** |     12.50 GB |
| `gemma4-e4b` (`Q8_0`)                            |   8.19 GB |    1 |     631 / 982 |     41.6 |      97.9% |      69.3 |     85.4% |     97.0% |     100% / 100% |      5.75 GB |
| `gemma4-e4b` (`Q4_K_M`)                          |   4.98 GB |    1 |     447 / 684 |     62.6 |      97.9% |      66.2 |     83.3% |     96.6% |     100% / 100% |      3.32 GB |

_Both `UD-Q2_K_XL` and `UD-IQ3_S` scored **`285/288 (99.0%)`** (`KO→EN 201/201 = 100.0%`), missing only `ho-en-10` (`열여덟` vs `18`). `E4B` failed primarily on spelled-out verse refs (`chapter 1 verse 8`) and Korean digits._

### Concurrent LLM + STT Wired-Memory Matrix (`19.585 GB` Limit)

| Pair                                      |    Base |     Peak Wired |     AI Delta |      Headroom |   STT Mean (p95) | Harsh / Organ / Terms / Sil     |
| ----------------------------------------- | ------: | -------------: | -----------: | ------------: | ---------------: | ------------------------------- |
| `q2kxl + full-cpu-mm` (`-t 12`)           | 3.21 GB | 14.28–14.61 GB |     11.40 GB | +4.97–5.30 GB |  456 ms (1,008)¹ | **0.00% / 0.00% / 64/68 / 4/4** |
| `q2kxl + nano-gpu`                        | 3.18 GB |       15.22 GB |     12.04 GB |      +4.36 GB |      79 ms (142) | 5.06% / 0.00% / 62/68 / 3/4     |
| `iq3s + full-cpu-mm`                      | 3.16 GB |       15.38 GB |     12.22 GB |      +4.20 GB |  775 ms (1,756)² | 0.00% / 0.00% / 64/68 / 4/4     |
| `iq3s + nano-gpu`                         | 3.24 GB |       15.93 GB |     12.69 GB |      +3.66 GB |      79 ms (142) | 5.06% / 0.00% / 62/68 / 3/4     |
| **`q2kxl + full-gpu` (Balanced, chosen)** | 3.25 GB |   **16.96 GB** | **13.70 GB** |  **+2.63 GB** | **209 ms (497)** | **0.00% / 0.00% / 64/68 / 4/4** |
| `iq4xs + full-gpu` (`Best`, old def.)     | 3.27 GB |   **19.98 GB** | **16.71 GB** |  **−0.40 GB** |     209 ms (497) | 0.00% / 0.00% / 64/68 / 4/4     |

¹ Under heavy concurrent LLM decode loop (`--with-llm`), `-t 12` averaged `555 ms (+58 ms)` vs `-t 10` `606 ms (+93 ms)` (on 15-core M5 Pro: 5 P-cores + 10 E-cores). Live `bun run local-ai` smoke test measured **`13.85 / 19.585 GB` (`+5.73 GB` headroom)** with **0 `coreaudiod` errors**. ² Default `n_threads = 5` before `-t 12` (`-t 8`: `542 ms`, `-t 10`: `503 ms`, `-t 12`: `462 ms` sermon slice).

### Idle GPU Sleep (`--sleep-idle-seconds`)

Tested with `--sleep-idle-seconds 10` on `UD-Q2_K_XL` + `cohere-transcribe-2.0` (`--no-mmproj-offload`):

- Wired memory dropped from **`14.32 GB` hot → `2.76 GB` sleeping** (`base = 3.01 GB`; footprints `55 MB` LLM / `84 MB` STT).
- `/health` and `/v1/models` remained **`200 OK`** while sleeping (no false offline alerts).
- First-request wake latency: **`1,386 ms` LLM** (incl. `555 ms` decode), **`1,654 ms` full Cohere CPU-mmproj** (incl. `1,059 ms` encode/decode), **`295 ms` Cohere Nano**.

---

## Local Server Flag Tuning (`bun run local-ai`)

Every candidate `llama-server` and `whisper-server` flag was A/B benchmarked before locking defaults; flags without a measured win were dropped. Together, the kept flags save **~350 MB** of warm RSS on the default setup and cap RAM prompt cache from **16 GiB (`8 GiB × 2`) → 256 MiB total** with zero accuracy or KV-cache hit regression.

### LLM (`eval-translation --suite all`, 96 Items)

| Model            | Variant                                                        | Warm RSS                    | Mean / p95           |    tok/s | Cache Hit | Det-Pass (Holdout)        | Verdict   |
| ---------------- | -------------------------------------------------------------- | --------------------------- | -------------------- | -------: | --------: | ------------------------- | --------- |
| `gemma4-26b-a4b` | Baseline (`-c 4096`)                                           | 13,688–13,755 MB            | 501.5 / 769.8 ms     |     58.6 |     72.4% | 95/96 (48/48, 74.36 chrF) | Reference |
| `gemma4-26b-a4b` | `-c 2048`                                                      | **13,454–13,517 MB** (−235) | **497.3 / 789.0 ms** | **59.2** | **72.4%** | 95/96 (48/48, 74.20 chrF) | **Kept**  |
| `gemma4-26b-a4b` | `--cache-ram 256`                                              | 13,621 MB _(cap)_           | 504.6 / 770.2 ms     |     58.4 | **72.4%** | 95/96 (48/48, 74.05 chrF) | **Kept**  |
| `gemma4-26b-a4b` | `--cache-ram 0`                                                | 13,704 MB                   | 502.7 / 785.0 ms     |     59.1 |     70.0% | 95/96 (48/48)             | Rejected  |
| `gemma4-26b-a4b` | `-bs` (backend sampling)                                       | 13,755 MB                   | 516.6 / 796.5 ms     |     57.6 |     72.4% | 95/96 (48/48)             | Rejected  |
| `gemma4-26b-a4b` | `--reasoning off`                                              | 13,591 MB                   | 518.8 / 798.7 ms     |     56.8 |     72.4% | 95/96 (48/48)             | Rejected  |
| `qwen3-4b`       | Baseline (`-c 4096`)                                           | 2,879 MB                    | 384.3 / 620.6 ms     |     78.0 |     72.4% | 88/96 (44/48)             | Reference |
| `qwen3-4b`       | Tuned (`-c 2048`, `--cache-ram 256`, `--no-webui`, `-ngl all`) | **2,752 MB** (−127)         | **378.5 / 601.6 ms** | **78.9** | **72.4%** | **90/96** (44/48)         | **Kept**  |

### STT (`eval-stt --post-correct`)

| Model                               | Variant                                                      | Post-run RSS        | Mean / p95               | Serm KO / EN      | Terms       | Silence | Verdict         |
| ----------------------------------- | ------------------------------------------------------------ | ------------------- | ------------------------ | ----------------- | ----------- | ------- | --------------- |
| `cohere-transcribe-2.0` (207 clips) | Baseline (`f16` KV, default `cache-ram`)                     | 2,520 MB            | 258.3 / 496.2 ms         | 3.58% / 3.05%     | 140/146     | 8/8     | Reference       |
| `cohere-transcribe-2.0` (207 clips) | Tuned (`q8_0` KV, `--cache-ram 0`, `--no-webui`, `-ngl all`) | **2,405 MB** (−116) | 260.6 / 521.3 ms         | **3.58% / 3.05%** | **140/146** | **8/8** | **Kept**        |
| `cohere-transcribe-2.0` (64 fast)   | `-bs` / `-c 1024`                                            | 2,438 / 2,386 MB    | 229.8 / 230.7 ms         | 1.92% / 5.65%     | 64/68       | 4/4     | Rejected        |
| `whisper-large-v3-turbo` (64 fast)  | Baseline vs `-bo 1` vs `-t 8`                                | 1,170 MB            | 306.7 / 306.7 / 308.4 ms | 2.35% / 4.03%     | 66/68       | 4/4     | Already optimal |

**Proxy & lifecycle hardening (verified live):**

- **CORS + PNA proxy:** Caches `OPTIONS` preflights for 10 min (`Access-Control-Max-Age: 600`), strips hop-by-hop headers, maps client aborts to `499` instead of fake `503` loading errors, reports per-server phases (`Downloading models…` / `Loading model…`), and exits cleanly on `EADDRINUSE`.
- **Supervisor & offline mode:** Boots LLM and STT in parallel (`0.3–0.5 s` warm boot under `OFFLINE=1`), fails fast on startup errors with stderr tail, auto-restarts only a crashed server mid-service (up to 3× / 60 s with `1 s / 2 s / 4 s` backoff while the peer stays `200 OK`), and escalates to `SIGKILL` after 3 s on shutdown leaving `0` stray processes.

---

## Reproducing

```bash
# Local AI servers (auto-selects light/balanced/best by RAM)
bun run local-ai
# Explicit presets:
LOCAL_AI_PRESET=light bun run local-ai     # 8–16 GB (cohere-nano + qwen3-4b)
LOCAL_AI_PRESET=balanced bun run local-ai  # 24 GB Mac (cohere-2.0 GPU + gemma4-26b UD-Q2_K_XL)
LOCAL_AI_PRESET=best bun run local-ai      # 32 GB+ Mac (cohere-2.0 GPU + gemma4-26b UD-IQ4_XS)

# STT (207 clips; --profile fast for 72)
bun run eval-stt --preset cohere-transcribe-2.0 --profile full --prompt-mode none --post-correct --out /tmp/stt-cohere2.json
bun run eval-stt --preset cohere-transcribe-2.0-nano --profile full --prompt-mode none --post-correct --out /tmp/stt-nano.json
bun run eval-stt --compare /tmp/stt-cohere2.json /tmp/stt-nano.json

# Streaming VAD, contention probe, and Browser WebGPU STT
bun run eval-stt-pipeline --preset cohere-transcribe-2.0 --prompt-mode none --hang-ms 700 --post-correct
bun run eval-stt --preset cohere-transcribe-2.0 --profile fast --prompt-mode none --with-llm http://localhost:8080/v1
bun run eval-stt-webgpu --profile fast --post-correct --out /tmp/webgpu-stt-nano.json

# Translation (96 items) and comparison
bun run eval-translation --sweep gemma4-26b-a4b qwen3-4b --suite all --runs 3 --out-dir /tmp/eval-sweep
bun run eval-translation --compare /tmp/eval-sweep/eval-*.json
```
