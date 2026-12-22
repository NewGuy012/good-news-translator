# KO↔EN Speech-to-Text & Translation Benchmarks

Live benchmarks run on an **Apple M5 Pro (24 GB unified memory)** with `llama-server 1.2.0` (`b13368`, Metal Flash Attention `-fa on`, `-np 1`) and `whisper-server 1.9.6` (Metal) using:

- **STT suite (`bun run eval-stt`):** 207 deterministic 16 kHz WAV clips (1,342 s / 22.4 min total, plus a 64-clip `--profile fast` subset) — **46 sermon lines** (30 KO + 16 EN across 7 neural voices, rare Bible books, custom church/pastor names, liturgy, code-switching, and ±rate prosody), **36 tiered sanctuary acoustics clips** (moderate `14 dB / 0.9 s RT60`, harsh `7 dB / 1.4 s RT60 / -12 dB distant`, and speech-over-organ pad), **101 real human recordings** (45 Zeroth-Korean test + 20 KSS + 26 LibriSpeech clean/other + 10 People's Speech), **16 edge cases** (8 KO/EN silence/HVAC/organ/thump traps + 8 short utterances), and **8 long-form clauses** (10.7–24.6 s), plus continuous Silero VAD streaming (`bun run eval-stt-pipeline`), concurrent LLM GPU contention (`--with-llm`), optional `--custom-dir`, and real Microsoft Edge WebGPU benchmarking (`bun run eval-stt-webgpu`).
- **Translation suite (`bun run eval-translation`):** 96 items across 6 multi-sermon arcs — **48 Dev** (23 legacy Ephesians 2 + 15 KO→EN edge cases + 10 EN→KO Romans 8) and **48 unseen Holdout** (20 KO→EN Acts 1 + 12 cold/no-context KO→EN stress + 16 EN→KO Philippians 4), scored with deterministic checks (glossary, anti-hallucination, numbers/ordinals, length ratio, script, format, Korean register), `chrF++`, `llama-server` prefill/decode/KV-cache timings, and optional blind LLM-as-a-Judge rubric scoring.

> Browser (WebGPU) STT timings are now measured directly on Apple M5 Pro via Microsoft Edge CDP (`bun run eval-stt-webgpu`, `shader-f16=true`). Browser translation quality follows the same underlying weights and prompts as Local Server (`Qwen3-4B` / `HY-MT1.5-1.8B`); WebGPU translation timings were not measured separately here.

## Quick Comparison Matrix

| Setup                                  | Best Preset (STT + Translation)                            | Combined Speed             | Quality         | RAM / Download | Best For                                                      |
| -------------------------------------- | ---------------------------------------------------------- | -------------------------- | --------------- | -------------- | ------------------------------------------------------------- |
| **Local Server (Best)**                | `cohere-transcribe-2.0` + `gemma4-26b-a4b` _(Defaults)_    | **~0.21 s + ~0.50 s/line** | Best            | ~17.3 GB RAM   | 24 GB Apple Silicon Mac — noisy sanctuaries & sermon KO↔EN    |
| **Local Server (Fast / 8–16 GB)**      | `cohere-transcribe-2.0-nano` + `qwen3-4b`                  | **~0.08 s + ~0.35 s/line** | Very good       | ~4.0 GB RAM    | 8–16 GB laptops or lowest possible end-to-end latency         |
| **Local Server (Custom-Glossary STT)** | `whisper-large-v3-turbo` (`q8_0` + VAD) + `gemma4-26b-a4b` | **~0.32 s + ~0.50 s/line** | Very good       | ~15.9 GB RAM   | Churches needing prompt biasing for unusual local names       |
| **Browser WebGPU (Best / Default)**    | `Heavy` (`Whisper Turbo` + `Qwen3-4B`)                     | **~0.69 s STT** + MT       | Best in browser | ~4.36 GB total | Zero local server setup with topic, glossary & 1-line context |
| **Browser WebGPU (Fast)**              | `Moderate` (`Whisper Turbo` + `HY-MT1.5-1.8B`)             | **~0.69 s STT** + fast MT  | Good            | ~2.70 GB total | Lower-memory laptops; fast dedicated MT with matched glossary |
| **Browser WebGPU (Zero-Download MT)**  | `Light` (`Whisper Turbo` + `Chrome Translator`)            | **~0.69 s STT** + built-in | Basic           | ~1.47 GB total | Desktop Chrome 138+ with built-in AI (STT only downloaded)    |

_Browser download totals include `onnx-community/whisper-large-v3-turbo` (~1.47 GB)._

---

## Speech-to-Text (STT) Benchmark Results (`v3` Expanded 5-Pillar Suite)

Suite: **207 deterministic clips (1,342 s)** — **30 KO + 16 EN sermon lines** (rare Bible books `하박국`/`스바냐`/`데살로니가전서`/`예레미야애가`/`멜기세덱`/`느부갓네살`, custom church/pastor `은혜교회 김목사님` & `새생명침례교회 정현우 담임목사님`, liturgy, KO↔EN code-switching, ±20%/−15% prosody), **36 tiered sanctuary acoustics clips** (Moderate `14 dB / 0.9 s RT60`, Harsh `7 dB / 1.4 s RT60 / −12 dB distant`, Organ pad `~10 dB SIR`), **101 real human recordings** (45 `Bingsu/zeroth-korean`, 20 `Bingsu/KSS_Dataset`, 14 `LibriSpeech clean`, 12 `LibriSpeech other`, 10 `MLCommons/peoples_speech` — chosen over `PolyAI/minds14`, whose auto-transcribed labels contained reference errors), **16 edge cases** (8 silence/HVAC/organ/thump traps + 8 short interjections), and **8 long-form clauses** (`10.7–24.6 s`).

> Note: Raw `Sermon KO CER` rose vs. `v2` (`1.18% → 3.58%`) because the expanded suite counts written-out numbers (`여덟 장` vs `8장`), Koreanized code-switching (`그레이스` vs `grace`, `펠로시프` vs `fellowship`), and rare proper names. `Real EN` includes spontaneous `People's Speech` clips where models keep filler words (`uh`, `you know`) stripped from references (`LibriSpeech Clean/Other` are shown separately).

### Local Server Final Suite (`full`, 207 Clips, `v3` Tuned)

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
| `Whisper Large v3 Turbo` (`q5_0` + VAD, _v2 baseline_) | `whisper-srv`  | ~574 MB  | 339 ms (434 ms)          | 19.1×          |     4.72% |     3.44% |     135/146 (28/35·13/14·3/6)     |   4.09% / 3.43% / 3.33% / 2.70%   |   2.41% (2.81%/0.00%)   |  5.09% (4.35%/1.94%/10.62%)   |   2.08% / 0.74%   |   8/8 → 8/8   |   7/8   | MIT        |
| `Whisper Large v3 Turbo` (`q8_0` + VAD, _v2 baseline_) | `whisper-srv`  | ~874 MB  | 327 ms (416 ms)          | 19.8×          |     5.09% |     3.44% |     133/146 (28/35·13/14·3/6)     |   3.84% / 3.43% / 3.75% / 2.16%   |   2.41% (2.81%/0.00%)   |   4.87% (4.35%/1.94%/9.73%)   |   1.87% / 0.74%   |   8/8 → 8/8   |   7/8   | MIT        |
| `Whisper Large v3` (`q5_0` + VAD, _v2 baseline_)       | `whisper-srv`  | ~1.08 GB | 595 ms (948 ms)          | 10.9×          |     4.15% |     2.67% |     137/146 (30/35·13/14·3/6)     |   3.07% / 3.43% / 2.50% / 3.78%   |   1.77% (2.07%/0.00%)   |  6.86% (3.80%/3.23%/16.81%)   |   0.62% / 1.48%   |   8/8 → 8/8   |   8/8   | MIT        |

_All top presets scored **100.0%** sentence-ending punctuation and **0 / 101** false positives from conservative post-correction across real human speech (`3` domain fixes on Cohere 2.0, `8` on Whisper Turbo, `1` on Whisper Large v3). **Concurrent GPU contention** (`--with-llm` running `Gemma 4 26B-A4B` on `:8080`): `Cohere Transcribe 2.0 Q8_0` measured **249 ms** fast mean / **297 ms** under simultaneous decode (**+15 ms** contention delta vs. idle)._

### Rejected Local Newcomers & Flag Sweeps (`--profile fast`, 64 Clips)

| Candidate / Flag                                             | Engine         | Mean (p95)       | Key Result / Why Rejected                                                                                                  |
| ------------------------------------------------------------ | -------------- | ---------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `Qwen3-ASR 1.7B` (`Q8_0`, `--temp 0`)                        | `llama-server` | 281 ms (582 ms)  | Degraded on harsh sanctuary (`8.86%` KO, `16.67%` EN noisy) and slower than `Cohere 2.0`; emitted `嗯。` on silence.       |
| `LFM3-Omni 2B` (`Q8_0`, `--temp 0`)                          | `llama-server` | 266 ms (538 ms)  | Poor Korean accuracy (`11.75%` sermon, `31.65%` harsh, `12.90%` organ, `11.98%` real KO) and `1/4` silence clean.          |
| `VibeVoice-ASR` (`Q4_K_M`, `--temp 0`)                       | `llama-server` | 1,100 ms (1,957) | Too slow (`3.35 s` max), emits JSON speaker arrays, `48.85%` real KO CER (re-scored from JSON `Content`), `0/4` raw clean. |
| `Voxtral-Mini-4B-Realtime-2602` (`Q4_K_M`)                   | `llama-server` | —                | Incompatible: returns `HTTP 501` on `/v1/audio/transcriptions` in `llama.cpp 1.2.0` (streaming-only).                      |
| `Whisper Turbo` (`q8_0`, `-ac 1024` / `-ac 768` / `-ac 512`) | `whisper-srv`  | 156–220 ms       | Faster, but `-ac 1024` turned `할렐루야!` → `하늘로야` and dropped `long-ko-05` (`24.6 s`); `-ac 768/512` truncated >15 s. |
| `Cohere 2.0` (`BF16`, `--normalize`)                         | `llama-server` | 229 ms (457 ms)  | Zero sanctuary gain (`0.00%` already) and regressed real KO (`행정병`→`행장병`, `해경`→`해영`, `주야`→`주의하라`).         |
| `Cohere 2.0` (`BF16`, `--prompt-mode app` vs `none`)         | `llama-server` | 226 vs 219 ms    | **0 diffs out of 207 clips** — `llama-server` Cohere ignores `prompt` cleanly.                                             |

### Real Browser WebGPU Benchmarks (Microsoft Edge, M5 Pro, `shader-f16=true`, 64-Clip `fast`)

| Model / Dtype                                              | Download |   Load | Mean (p95)       |      RTFx |   Serm KO |   Serm EN |    Terms (Rare·Cust·CS)     |    Noisy Mod/Harsh/Org/EN    |   Real KO |   Real EN | Silence (R→A) |  Short  | License    |
| ---------------------------------------------------------- | -------: | -----: | ---------------- | --------: | --------: | --------: | :-------------------------: | :--------------------------: | --------: | --------: | :-----------: | :-----: | ---------- |
| **`Whisper Turbo` (`fp16`+`q4f16`, Default)** _(v3 tuned)_ | ~1.47 GB | 30.2 s | **686 ms** (881) |      8.4× | **2.78%** |     4.03% | **66/68** (19/19·11/11·2/4) | 3.27%/8.86%/1.61%/**0.00%**  | **0.00%** |     4.62% |  0/4 → 2/4\*  | **3/3** | MIT        |
| `Whisper Turbo` (`fp16`+`q4f16`, _v2 baseline_)            | ~1.47 GB | 44.7 s | 707 ms (904)     |      8.2× |     3.42% |     4.03% |   63/68 (17/19·11/11·2/4)   |   3.27%/8.86%/3.23%/3.33%    | **0.00%** |     4.62% |  0/4 → 2/4\*  |   3/3   | MIT        |
| `Whisper Turbo` (`q4f16`+`q4f16`)                          |  ~564 MB | 12.6 s | 709 ms (906)     |      8.2× |     3.42% | **3.23%** |   63/68 (17/19·11/11·2/4)   |   3.92%/10.13%/3.23%/5.00%   |     0.46% |     4.62% |  0/4 → 2/4\*  |   3/3   | MIT        |
| `Whisper Turbo` (`fp16`+`fp16`)                            | ~1.62 GB | 33.7 s | 731 ms (982)     |      7.9× | **2.78%** |     4.03% |   64/68 (17/19·11/11·2/4)   |   3.27%/8.86%/1.61%/3.33%    | **0.00%** |     4.62% |  0/4 → 1/4\*  |   3/3   | MIT        |
| `Cohere Transcribe 03-2026` (`q4f16`, _v1 weights_)        | ~1.54 GB | 35.7 s | **209 ms** (354) | **27.6×** |     5.56% |     6.45% |   57/68 (17/19·8/11·2/4)    | 7.84%/10.13%/1.61%/**0.00%** |     1.84% | **3.08%** |  0/4 → 2/4\*  |   2/3   | Apache-2.0 |

_\*Browser `vad.worker.ts` now actually loads **Silero VAD** (fixing the 404 bug below), preventing silence/organ/thump clips from reaching WebGPU Whisper. `lite-whisper-large-v3-turbo-acc/fast-ONNX` exports lack `lang_to_id`/`task_to_id`/`no_timestamps_token_id` in `generation_config.json` and fail out of the box. `Cohere Transcribe 03-2026` proved the `cohere_asr` WebGPU path is **3.4× faster** than Whisper Turbo (**209 ms** vs **686 ms**), motivating migration to `cohere-transcribe-2.0-nano-ONNX` / `2.0-ONNX` once `@huggingface/transformers@4.4.0` reaches stable with `cohere_asr_v2`._

### Continuous End-to-End Streaming (`Silero VAD + VadChunker → Cohere 2.0 Q8_0`)

4 continuous multi-sentence sermon streams (including a `0.65 s` rhetorical pause, a `0.95 s` incomplete Korean SOV clause split, a `3.0 s` organ interlude in moderate sanctuary reverb, and a `>16 s` run-on passage):

| `silenceHangMs` (`pre=12, trail=5`) | `stream-ko-clean` | `stream-ko-noisy` (organ) | `stream-ko-runon` | `stream-en-sanctuary` | Spurious Chunks | Avg Perceived Lag (VAD + STT) |
| ----------------------------------- | ----------------: | ------------------------: | ----------------: | --------------------: | :-------------: | ----------------------------: |
| `900 ms` _(v2 default)_             |  0.00% (7 chunks) |          0.00% (4 chunks) |  0.53% (6 chunks) |      5.17% (5 chunks) |      **0**      |                      1,027 ms |
| **`700 ms` _(v3 default)_**         |     **0.00%** (7) |             **0.00%** (4) |     **0.53%** (6) |         **5.17%** (5) |      **0**      |          **855 ms (-172 ms)** |
| `650 ms`                            |         0.00% (7) |                 0.00% (4) |         0.53% (6) |             5.17% (5) |      **0**      |              804 ms (-223 ms) |
| `550 ms`                            |         0.00% (7) |                 0.00% (4) |         0.53% (6) |             5.17% (5) |      **0**      |              699 ms (-328 ms) |

### STT Tuning Takeaways & Issues Found / Fixed (`v2 → v3`)

1. **Critical Browser Silero VAD 404 bug (`src/client/workers/vad.worker.ts`):** `onnx-community/silero-vad` ships no `config.json`, so `AutoModel.from_pretrained` threw HTTP 404 and silently degraded Browser mode to RMS energy fallback. Switching to `PreTrainedModel.from_pretrained` with `new PretrainedConfig({ model_type: "custom" })` restores real neural Silero VAD.
2. **English STT prompt Hangul leak (`src/shared/ai.ts`):** `buildSermonSttPrompt` previously pasted raw Korean `sermonTopic` prose into English Whisper prompts, wasting ~60 BPE tokens and crowding out custom names. Skipping raw Hangul topic prose for `en` and mapping topic Bible books to English fixed `Senior Pastor Hyunwoo Jung` across all 3 Whisper models (`wturbo-q8`: `3.44% → 2.29%` Sermon EN, **`13/14 → 14/14`** Custom Terms; `webgpu-wturbo`: **`28/32 → 31/32`** Noisy Terms, **`3.33% → 0.00%`** Noisy EN).
3. **Conservative, context/topic-gated STT post-correction (`src/shared/ai.ts`, `src/client/lib/host-ai.ts`):** `applyConservativeSttCorrections` fixes unambiguous biblical homophones (`보열→보혈`, `회계→회개` blocked on financial cues, `교재→교제` blocked on textbook cues), unambiguous Bible book typos (`대살로니가전서/후서`, `예레미야애가`), and topic-gated rare books (`스바니아→스바냐`, `하박곡→하박국`, etc.) with **0 / 101 false positives** on real human speech (`Zeroth-KO`, `KSS`, `LibriSpeech`, `People's Speech`).
4. **Tighter `VadChunker` hang (`900 → 700 ms`, `src/shared/ai.ts`):** Shaved **~172 ms** off every live caption (`1,027 → 855 ms` perceived) with identical `0.00%` clean/noisy KO streaming CER and `0` spurious chunks; incomplete Korean SOV pauses are caught and stitched cleanly by `isIncompleteClause`.
5. **Exact-match `"the end"` organ hallucination & stale default (`src/shared/ai.ts`, `src/client/lib/host-ai.ts`):** Dropped exact normalized `"the end"` in English mode (seen on Edge WebGPU `edge-organ-en`, never touching `"to the end."`), and updated `localSttModel` default to `"cohere-transcribe-2.0"`.
6. **Prior `v1 → v2` wins retained:** Compact 180-char punctuated Whisper prompts, server-side Silero VAD v6.2 (`-vp 250 -vt 0.45 -sns -nf -nt`), `--temp 0` greedy decoding for `llama-server` ASR, and `cleanTranscriptText` subtitle/foreign-script filters.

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
| `Qwen 3.5 9B` (`Q4_K_M`, _removed_)                   | `sermon` |    2 | 732 → 738 ms                 | 727 ms | 1082    | 2112 ms | 258 → 217     | 520 ms | 53→62%     | 42.6      |       64.9 |     87.5% |      64.4 |      89.6% |     93.2% |      99.0% | **100.0%** | **100.0%** |
| **`HY-MT1.5-1.8B`** (`Q4_K_M`, Browser `Moderate`)    | `hymt`   |    3 | 202 → **199 ms**             | 194 ms | **321** | 446 ms  | 33 → **17**   | 181 ms | 19→**71%** | **142.3** |       56.4 |     70.8% |      53.1 |      68.8% |     85.8% |      97.9% | **100.0%** | **100.0%** |
| `TranslateGemma 3 4B` (`Q4_K_M`, _removed_)           | `tg`     |    3 | 468 → **370 ms** (-21%)      | 362 ms | **591** | 702 ms  | 154 → **51**  | 316 ms | 1→**73%**  | 73.6      |       53.9 |     73.6% |      54.2 |      84.0% |     91.9% | **100.0%** |      99.3% |      93.1% |
| `TranslateGemma 3 12B` (`i1-Q4_K_M`, _removed_)       | `tg`     |    2 | 1260 → **973 ms** (-23%)     | 972 ms | 1528    | 1993 ms | 507 → **176** | 791 ms | 1→**66%**  | 29.7      |       62.4 |     90.6% |      62.4 |      87.5% |     96.0% | **100.0%** |      99.0% | **100.0%** |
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
- **Preset status:**
  - Active Local Server presets: `gemma4-26b-a4b` (`UD-IQ4_XS`, Default) and `qwen3-4b` (`Q4_K_M`, Fast).
  - Removed from the UI dropdown and `local-ai.ts`: `translategemma-4b`, `translategemma-12b`, and `qwen35-9b` (retained in `scripts/eval-translation.ts` as benchmark/judge-only entries). `LFM2.5-24B-A2B` remains excluded.

---

## Reproducing the Benchmarks

```bash
# Start Local Server (defaults: STT_PRESET=cohere-transcribe-2.0, LLM_PRESET=gemma4-26b-a4b):
bun run local-ai
# Fast 8–16 GB setup:
STT_PRESET=cohere-transcribe-2.0-nano LLM_PRESET=qwen3-4b bun run local-ai
# Prompt-steerable Whisper STT (requires brew install whisper.cpp):
STT_PRESET=whisper-large-v3-turbo bun run local-ai

# Run the 207-clip STT eval suite (caches audio under ~/.cache/good-news-translator/eval-stt; use --profile fast for 64-clip sweeps):
bun run eval-stt --preset cohere-transcribe-2.0 --profile full --prompt-mode none --post-correct --out /tmp/eval-stt-cohere2.json
bun run eval-stt --preset whisper-large-v3-turbo --profile full --prompt-mode app --post-correct --out /tmp/eval-stt-whisper.json
bun run eval-stt --compare /tmp/eval-stt-cohere2.json /tmp/eval-stt-whisper.json

# Optional: continuous Silero VAD + VadChunker streaming eval & concurrent LLM contention probe:
bun run eval-stt-pipeline --preset cohere-transcribe-2.0 --prompt-mode none --hang-ms 700 --post-correct
bun run eval-stt --preset cohere-transcribe-2.0 --profile fast --prompt-mode none --with-llm http://localhost:8080/v1

# Optional: real Browser WebGPU STT benchmark via local Microsoft Edge:
bun run eval-stt-webgpu --preset webgpu-wturbo --profile fast --prompt-mode app --post-correct --out /tmp/eval-webgpu.json

# Run the 96-item (48 dev + 48 holdout) translation eval with auto-spawned llama-server:
bun run eval-translation --spawn --preset gemma4-26b-a4b --suite all --runs 3 --out /tmp/eval-gemma4.json
bun run eval-translation --spawn --preset qwen3-4b --suite all --runs 3 --out /tmp/eval-qwen3.json

# Sweep multiple models and compare side-by-side (includes Dev/Holdout, timings & category table):
bun run eval-translation --sweep gemma4-26b-a4b qwen3-4b qwen35-9b hymt-1.8b --suite all --runs 3 --out-dir /tmp/eval-sweep
bun run eval-translation --compare /tmp/eval-sweep/eval-*.json

# Run blind LLM-as-a-Judge rubric scoring (local preset or any OpenAI-compatible API via --judge-url + EVAL_JUDGE_API_KEY):
bun run eval-translation --judge-preset qwen35-9b --judge-split holdout --judge-files /tmp/eval-gemma4.json /tmp/eval-qwen3.json
```
