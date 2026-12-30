# Roadmap

Planned upgrades in priority order — **Korean → English** first, followed by Mac Studio booth hardware, additional languages, and optional offline LAN mode. All quality work uses **prompt tuning, inference tuning, and off-the-shelf models only** (no fine-tuning — see [Architecture](./architecture.md#booth-ai-pipeline)).

> See also: [README](../README.md) · [Architecture](./architecture.md) · [Benchmarks](./benchmark.md)

## Overview

| Priority | Upgrade                                            | Mode            | Status / Trigger                                                   |
| -------- | -------------------------------------------------- | --------------- | ------------------------------------------------------------------ |
| **P1**   | Faster, smaller Browser STT (`Cohere 2.0 Nano`)    | Browser WebGPU  | **Done** (bump `@huggingface/transformers` on `4.4.0` GA)          |
| **P2**   | Prompt, glossary & KV-cache tuning (`Qwen3-4B`)    | Browser / Local | **Done** (`288/288` Gemma 4, `95.8%` WebGPU Qwen3-4B, `−53%` TTFT) |
| **P3**   | Mac Studio Local Server upgrades (`Max` / `Ultra`) | Local Server    | **Next** — if upgrading booth to Mac Studio (36–512 GB)            |
| **P4**   | Multi-language support (beyond KO ↔ EN)            | All             | When adding additional church languages                            |
| **P5**   | Offline / Local-LAN relay mode                     | Local / LAN     | For sanctuaries without reliable internet                          |
| **Exp.** | Opt-in `Gemma 4 26B-A4B` WebGPU preset             | Browser WebGPU  | **Waiting** — official `onnx-community` export (`32 GB+` desktops) |

---

## Priority 3 — Mac Studio Upgrades (`Max` / `Ultra`)

Applies to **Local Server** mode only (Browser mode remains bounded by WebGPU / ONNX limits). Higher unified memory and memory bandwidth improve translation precision, cut latency, and unlock parallel booth features.

### Hardware Tiers & Candidate Models

| Machine Tier            | Memory    | Recommended / Candidate Models                                                                                      | Est. MT Latency                              | Primary Win                                              |
| ----------------------- | --------- | ------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- | -------------------------------------------------------- |
| **M5 Pro** _(baseline)_ | 24 GB     | `Gemma 4 26B-A4B` (`UD-Q2_K_XL`, `q8_0` KV) + `Cohere 2.0` (`Q8_0`, GPU, `Balanced`)                                | `~0.45 s` (`~1.4 s` E2E)                     | All-GPU, ~2.6 GB wired headroom under 19.6 GB cap        |
| **Mac Studio Max**      | 32–64 GB  | `Gemma 4 26B-A4B` (`UD-IQ4_XS` `Best` ~16.7 GB wired, `UD-Q6_K_XL` ~23 GB, or `Q8_0` ~27 GB) + GPU `Cohere 2.0`     | `~0.35–0.55 s`                               | Full 4–8 bit precision + comfortable RAM margin          |
| **Mac Studio Max**      | 64–128 GB | `Gemma 4 26B-A4B` (`Q8_0`) or A/B `Gemma 4 31B` (`UD-Q4_K_XL`), `Qwen3.5-35B-A3B` (`Q8_0`), or `Qwen4-35B-A3B`¹     | `~0.35–0.50 s` (26B) / `~1.1–1.5 s` (31B)    | Larger-model headroom + co-hosted AV booth apps          |
| **Mac Studio Ultra**    | 96–512 GB | `Gemma 4 26B-A4B` (`Q8_0`) or A/B `Gemma 4 31B` (`Q8_0`/`UD-Q4_K_XL`) & `Qwen3.5-122B-A10B` (`UD-Q4_K_XL`, 128 GB+) | `~0.2–0.3 s` (26B) / `~0.6–1.0 s` (31B/122B) | Near `~1.0 s` E2E or frontier prose + parallel LLM slots |

¹ `Qwen4-35B-A3B` adds a ~20B n-gram/Engram table (`--ple` / `--lazy-mode`, not yet wired into [local-ai.ts](../scripts/local-ai.ts)); when A/B testing, verify KO↔EN script purity with thinking off (reported Chinese character leakage) alongside Holdout `chrF++` and latency.

### Zero-Code Upgrades Available Today

[local-ai.ts](../scripts/local-ai.ts) already supports swapping quantizations, models, and `f16` KV cache via environment variables. Because `Gemma 4 26B-A4B` already scores `100%` deterministic pass ([Benchmarks](./benchmark.md)), evaluate larger models on Holdout `chrF++` and blind judge quality before switching defaults:

```bash
# Run Gemma 4 26B-A4B Q8_0 with f16 KV cache:
LLM_KV_TYPE=f16 LLM_REPO=unsloth/gemma-4-26B-A4B-it-GGUF:Q8_0 bun run local-ai

# Benchmark candidate models / quants on the 96-item suite:
bun run eval-translation --spawn --preset gemma4-26b-a4b --hf unsloth/gemma-4-26B-A4B-it-GGUF:Q8_0 --label gemma4-26b-q8 --suite all --runs 3 --out /tmp/eval-gemma4-26b-q8.json
```

### Potential Improvements Unlocked on `Max` / `Ultra`

- **Native Apple MLX backend (`mlx-lm` / `vllm-mlx`):** Benchmark MLX OpenAI-compatible serving on 64 GB+ `Max`/`Ultra` against `llama-server` for higher memory-bandwidth utilization and prefix caching (drop-in compatible with [host-ai.ts](../src/client/lib/host-ai.ts)).
- **Larger prompt cache & parallel slots ([local-ai.ts](../scripts/local-ai.ts)):** Lift the 24 GB memory caps (`--cache-ram 256`, `-np 1`) to keep both KO→EN and EN→KO system-prompt KV caches hot across direction switches and serve concurrent requests without queuing.
- **Lower pause-to-caption (`~1.0 s` target on `Ultra`):** Eliminates concurrent STT/LLM GPU contention and leaves margin to revisit VAD `silenceHangMs` (`700 → 600–650 ms`, already verified `0` spurious chunks in [Benchmarks](./benchmark.md)).
- **Live translated interim captions (parallel slots):** [protocol.ts](../src/shared/protocol.ts) already carries `translatedText` on `interim` frames and Local Server streams SSE draft translations during live sentences; fast parallel slots reduce contention between live drafts and final commits across multi-language fan-out.
- **Parallel multi-language fan-out (pairs with P4):** Translate a single sermon into multiple listener languages concurrently (`-np 4+`) off one STT pass instead of queuing languages serially.
- **Richer cached sermon context:** Faster prefill allows A/B testing larger `MAX_SERMON_NOTES_LENGTH` (e.g., fuller sermon outlines/scripture in the static cached `system` prompt) or `MAX_CONTEXT_SEGMENTS > 1` (gating on `eval-translation` to ensure zero context bleed).
- **Single-box AV booth:** Spare unified RAM, dedicated media engines, and thermal headroom let one Mac Studio run Local AI alongside OBS/ProPresenter/recording and the optional LAN relay (P5) without stalls.

---

## Priority 4 — Multi-Language Support (Beyond KO ↔ EN)

Remains **Korean → English** first. Core wire and UI scaffolding already handles >2 languages (`SUPPORTED_LANGUAGES` in [protocol.ts](../src/shared/protocol.ts), `bcp47` voice lookup in [tts.ts](../src/client/lib/tts.ts), and dropdowns in [HostView.tsx](../src/client/components/HostView.tsx)).

1. **Language packs ([ai.ts](../src/shared/ai.ts)):** Split hardcoded KO/EN glossaries, matching rules, prompt rules, `isIncompleteClause`, and `computeMaxTranslationTokens` into per-language configs (e.g., Spanish, Mandarin, Japanese, Vietnamese).
2. **UI localization ([i18n.ts](../src/client/lib/i18n.ts)):** Add dictionaries beyond `en` and `ko`.
3. **Model, voice & eval checks:** Verify off-the-shelf STT, LLM, and phone `speechSynthesis` quality and add per-language dev/holdout fixtures in `scripts/` before enabling defaults.
4. **Multi-target rooms:** Optionally fan out one sermon into multiple listener languages at once (especially fast on Mac Studio parallel slots).

---

## Priority 5 — Offline / Local-LAN Relay Mode

Optional for sanctuaries without reliable internet; normal churches should keep the Cloudflare HTTPS relay (Wake Lock, PWA, QR codes). Audio already stays local — only caption text uses the relay.

- **Zero-code run today:** Pre-cache models (`bun run local-ai`), then boot offline with `OFFLINE=1 bun run local-ai` (or `-m` paths via `LLM_MODEL` / `STT_MODEL`). Run `bun run build && bunx wrangler dev --ip 0.0.0.0 --port 8787` on a dedicated Wi-Fi router (client isolation OFF, booth on Ethernet) and print Wi-Fi + `http://<booth-lan-ip>:8787/r/sunday` QR codes (plain HTTP skips Wake Lock / PWA install).
- **Future code upgrades:** Tiny `Bun.serve` LAN relay (drop Wrangler), bundled `silero-vad`, and configurable QR base URL in [HostView.tsx](../src/client/components/HostView.tsx).

---

## Experiment — Browser WebGPU `Gemma 4 26B-A4B` (`32 GB+` Opt-In)

`@huggingface/transformers@4.4.0` (`onnxruntime-web 1.31.1`) added WebGPU MoE support for `Gemma 4 26B-A4B`. Keep `Qwen3-4B-Instruct-2507` as the default (`~3.68 GB` total cache); only evaluate `26B-A4B` as an **opt-in desktop preset** for **32 GB+ RAM** machines with `shader-f16=true` and `≥20 GB` free disk.

- **Candidate export (trigger):** Official `onnx-community` `q4f16` text-only export only (skip community exports such as `james58899`, `kibitz-coach`, and `justinchuby`'s `~47.5 GB` `onnxruntime-genai` layout). Verify shard integrity and tokenizer/chat template before running gates.
- **Stop-at-first-fail test gates:**
  1. **Load & KV-cache smoke:** Check model class (`AutoModelForCausalLM` vs Gemma 4 multimodal), `enable_thinking: false` / `<|channel>thought` stripping, cold download + Cache API persistence (`~15 GB` stack), warm reload, and `0` console errors / `device.lost`. Test plain `generate()` first, then test `makeNonDestructiveCache` prefix KV reuse + `Alpha → Beta → Alpha` invalidation with Gemma 4's hybrid/shared KV cache.
  2. **Memory & audio headroom (3- & 4-worker stack):** Measure peak and steady `/usr/bin/footprint` (`gpu + tab`) alongside `Silero VAD` + `Cohere 2.0 Nano` (+ `Supertonic 3`). Check whether `onnxruntime-web 1.31.1` still duplicates weights across WASM + WebGPU and verify whether `24 GB` Macs exceed the `19.585 GB` wired cap / trigger `coreaudiod` errors.
  3. **96-item translation eval (Edge WebGPU probe):** Score the 96-item Dev + Holdout suite using the same prompt builder as [translate.worker.ts](../src/client/workers/translate.worker.ts). Compare against Browser `Qwen3-4B` (`95.8%` Det-Pass, `56.9` HO `chrF++`, `100%` EN→KO, `98.5%` gloss, `765 ms` mean / `1,146 ms` p95 / `299 ms` TTFT) and Local `Gemma 4 26B-A4B` (`100%` pass, `72.9` HO `chrF++`, `503 ms` mean).
  4. **Contention & 10-min soak:** Run concurrent `2 s` interim `Cohere 2.0 Nano` + MT and a 10-min continuous `VAD → STT → post-correct → MT` loop checking flat `phys_footprint`, JS heap, and `0` `device.lost`.
- **Pass criteria (to ship as opt-in `32 GB+` preset):**
  - Det-Pass **≥98%**, EN→KO **100%**, gloss **≥99%**, and HO `chrF++` **≥68** (meaningful jump over `Qwen3-4B`'s `56.9` to justify the `~14.3 GB` download).
  - Latency **≤800 ms mean / ≤1,200 ms p95** with `0` `device.lost` and comfortable RAM headroom on `32 GB+` (gate/warn `<32 GB` and `shader-f16=false`).
  - If any gate fails, record the blocker and numbers under [Evaluated & Ruled Out](#evaluated--ruled-out) and keep `Gemma 4 26B-A4B` Local Server–only.

---

## Shipped — P1 & P2

- **P1 — Browser & Local STT (`Cohere 2.0 Nano` / `Cohere 2.0`):** Standardized on Cohere Transcribe 2.0 and removed Whisper (single `llama.cpp` engine locally). Browser WebGPU STT got **3.25× faster** (`211 ms` mean), shrank disk cache `−1.1 GB` (`3.28 GB` total), and cut 3-worker steady `phys_footprint` `−31%` (`11.3 GB`). Full numbers in [Benchmarks](./benchmark.md).
  - _Follow-ups:_ `@huggingface/transformers` `4.4.0` GA bump and Korean spoken-verse-number normalizer (`다섯 장 십육 절` → `5장 16절`) are **Done**; manual Safari WebGPU smoke test remains before deploy.
- **P2 — Prompt, Glossary & KV-Cache Tuning:** Added dynamic Korean surname+title matching (36 × 17) and leaner static rules in [ai.ts](../src/shared/ai.ts) (`−21–24%` prompt tokens), plus static `system`-prompt KV-cache reuse in [translate.worker.ts](../src/client/workers/translate.worker.ts). `Gemma 4 26B-A4B` hit **`288/288 (100%)`** Local; `Qwen3-4B` reached `96.5%` Local / `95.8%` WebGPU (`100%` EN→KO, `church-title` `0% → 100%`), cutting WebGPU TTFT `−53%` (`641 → 299 ms`) and mean latency `−31%` (`1,106 → 765 ms`). Kept `Qwen3-4B-Instruct-2507-ONNX` and VAD `silenceHangMs = 700 ms`.

---

## Evaluated & Ruled Out

| Candidate / Idea                                                         | Why Ruled Out                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Model fine-tuning / LoRA**                                             | Excluded by design — prompt tuning, inference tuning, and off-the-shelf models only.                                                                                                                                                                                                                                                              |
| **Whisper (`large-v3-turbo` / `large-v3`)**                              | Dropped to standardize on Cohere 2.0 everywhere (`~3.25×` faster and `~1.1 GB` smaller in Browser WebGPU, better harsh-noise accuracy, single local engine).                                                                                                                                                                                      |
| **Smartphone Browser WebGPU "Light" preset (sub-4B ONNX)**               | `onnxruntime-web` duplicates weights in WASM + WebGPU (`~3.5–3.9×` disk: `5.2–7.0 GB` `phys_footprint` for `624 MB–1.86 GB` stacks), exceeding swapless iOS Safari's `~1.5–2.5 GB` Jetsam cap while dropping fidelity (`Qwen3.5-2B-OPT` `59.4%` pass; `≤1.5B` `0–41.7%`; `Whisper Small` `7.26%` Serm KO CER — see [Benchmarks](./benchmark.md)). |
| **`Qwen3.5-4B-ONNX-OPT` (Browser MT)**                                   | Smaller footprint (`6.97 GB`), but scored `85.4%` overall / `75.9%` EN→KO, inserted spaces in Korean refs (`8 장 28 절`), dropped numbers (`3층`), and ran slower (`1,048` vs `765 ms`).                                                                                                                                                          |
| **`gemma-4-E2B-it-ONNX` (Browser MT)**                                   | Fast (`614 ms` mean), but scored `84.4%` overall / `82.8%` EN→KO, leaked prior context (`en-01`), and spelled out Bible refs and numbers.                                                                                                                                                                                                         |
| **`TranslateGemma 3 27B`**                                               | Dense and slower; lacks sermon topic, context, pro-drop, and typo repair.                                                                                                                                                                                                                                                                         |
| **`Qwen3-ASR 1.7B`**                                                     | Weak in harsh noise (`8.86%` KO / `16.67%` EN) and emitted `嗯。` on silence.                                                                                                                                                                                                                                                                     |
| **Korean-only Whisper fine-tunes**                                       | Hurt English accuracy in bidirectional services.                                                                                                                                                                                                                                                                                                  |
| **Non-commercial Korean 30B+ (`Kanana-2`, `EXAONE 4.0`, `Solar Pro 2`)** | Licensing restricts default presets.                                                                                                                                                                                                                                                                                                              |
| **`HY-MT1.5-1.8B` (shipped preset)**                                     | Tencent's license excludes South Korea, the EU, and the UK (kept benchmark-only).                                                                                                                                                                                                                                                                 |
