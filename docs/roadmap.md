# Roadmap

Planned upgrades in priority order — focusing first on **Korean → English** speed and accuracy, then hardware upgrades, future languages, and optional offline LAN mode. All quality work uses **prompt tuning, inference tuning, and off-the-shelf models only** (no model fine-tuning — see [Architecture](./architecture.md#booth-ai-pipeline)).

> See also: [README](../README.md) · [Architecture](./architecture.md) · [Benchmarks](./benchmark.md)

## Overview

| Priority | Upgrade                                            | Mode            | Waiting On                                                                     |
| -------- | -------------------------------------------------- | --------------- | ------------------------------------------------------------------------------ |
| **P1**   | Faster, smaller Browser STT (`Cohere 2.0 Nano`)    | Browser WebGPU  | **Done** (pinned `@huggingface/transformers@4.4.0-next.2`; bump on `4.4.0` GA) |
| **P2**   | Prompt, glossary & KV-cache tuning (`Qwen3-4B`)    | Browser / Local | **Done** (`288/288` Gemma 4, `95.8%` WebGPU Qwen3-4B, −53% TTFT)               |
| **P3**   | Higher-capacity Local Server models (`Mac Studio`) | Local Server    | Mac Studio upgrade (36–512 GB unified memory)                                  |
| **P4**   | Multi-language support (beyond KO ↔ EN)            | All             | Need for additional church languages                                           |
| **P5**   | Offline / Local-LAN relay mode                     | Local / LAN     | Sanctuaries without reliable internet                                          |

---

## Priority 1 — Faster, Smaller Browser STT (`Cohere 2.0 Nano`) _(Done)_

Shipped across both Browser WebGPU and Local Server while **dropping Whisper completely** (single `llama.cpp` local engine; custom church/pastor names are enforced downstream via translation glossaries and `applyConservativeSttCorrections`). Pinned `"@huggingface/transformers": "4.4.0-next.2"` (`onnxruntime-web 1.31.1`, `@huggingface/tokenizers 0.3.0`) until stable `4.4.0` releases on npm.

- **Verified Browser WebGPU wins (real bundled 3 workers, Edge Metal-3, `shader-f16=true`; full tables in [Benchmarks](./benchmark.md)):**
  - `Cohere 2.0 Nano` (`q4f16`, `transcript_mode: "clean"`, `~376 MB`): **`211 ms`** mean / `446 ms` p95 (`28.2×` RTFx, **3.25× faster** than Whisper Turbo), `61/68` terms, `0.00%` organ CER, `4/4` silence, `3/3` short.
  - **Cache & unified memory:** `3.28 GB` total cache (`−~1.1 GB`), **`13,931 MB` peak / `11,271 MB` steady** `phys_footprint` (`−27% / −31%` vs Whisper Turbo + Qwen3-4B), `5.45 s` warm 3-worker reload, `0` warnings/errors.
  - **Remaining follow-ups:** Bump `"4.4.0-next.2"` → `"^4.4.0"` when stable publishes, run manual Safari WebGPU smoke test before deploy, and optionally add a compact Korean spoken-verse-number normalizer (`다섯 장 십육 절` → `5장 16절`) in `applyConservativeSttCorrections` (single-verse `요한복음 세 장 십육 절` → `John 3:16` and `하박국 두 장 사절` → `Habakkuk 2:4` already translate cleanly, while multi-verse `ko-23` tripped Qwen3-4B).

---

## Priority 2 — Prompt, Glossary & KV-Cache Tuning _(Done)_

- **Dynamic surname+title matching & leaner prompt ([ai.ts](../src/shared/ai.ts)):** Added 36 Korean surnames × 17 church titles after custom `weekly`/`church` overrides and trimmed static system rules (~21–24% fewer prompt tokens: `390 → 304–312` avg, `428 → 329–332` KO→EN).
  - **`Gemma 4 26B-A4B` (Local 96×3):** **`288/288 (100.0%)`**, `100.0%` gloss, `100.0%` hall-free, `503 ms` mean / `773 ms` p95.
  - **`Qwen3-4B` (Local 96×3):** `278/288 (96.5%)`, Dev `98.6%`, HO `94.4%` (`57.8 chrF++`), `church-title` **`0% → 100%`**, `scripture-quote` `93% → 100%`, `EN→KO` `87/87 (100%)`, `363 ms` mean / `575 ms` p95.
- **Static `system`-prompt KV-cache reuse ([translate.worker.ts](../src/client/workers/translate.worker.ts)):** Preserves immutable `system` KV tensors across turns via a non-destructive `DynamicCache` view (invalidates cleanly on any direction/topic/notes change).
  - **Edge WebGPU `Qwen3-4B` (96 items):** TTFT **`641 → 299 ms` (−53%; `652 → 147 ms` warm single-line)**, mean **`1,106 → 765 ms` (−31%)**, p95 **`1,472 → 1,138 ms`**, `0/96` transcript diffs, `92/96 (95.8%)` pass (`100%` EN→KO, `98.5%` gloss), flat 100-turn footprint (`12,863 → 12,923 MB`).
- **Model watch:** Screened `Qwen3.5-4B-ONNX-OPT` and `gemma-4-E2B-it-ONNX` on full 96-item Edge WebGPU; neither beat tuned + KV-reused `Qwen3-4B` (see [Evaluated & Ruled Out](#evaluated--ruled-out)). Keep `Qwen3-4B-Instruct-2507-ONNX` and VAD `silenceHangMs = 700 ms`.

---

## Priority 3 — Mac Studio Local Server Upgrades

Applies only to **Local Server** mode (Browser mode stays limited by WebGPU).

| Machine Tier            | Memory    | Recommended Models                                                     | Est. MT Latency  |
| ----------------------- | --------- | ---------------------------------------------------------------------- | ---------------- |
| **M5 Pro** _(baseline)_ | 24 GB     | `Gemma 4 26B-A4B` `UD-IQ4_XS` + `Cohere 2.0` `Q8_0`                    | ~0.50 s/line     |
| **Max (36–64 GB)**      | 36–64 GB  | `Gemma 4 26B-A4B` `Q8_0` (~27 GB) or `UD-Q6_K_XL` (~23 GB)             | ~0.35–0.55 s     |
| **Max (64–128 GB)**     | 64–128 GB | Optional `Gemma 4 31B` (`UD-Q4_K_XL`) or `Qwen3.5-35B-A3B` `Q8_0`      | ~1.1–1.5 s (31B) |
| **Ultra (96–512 GB)**   | 96–512 GB | A/B test `Gemma 4 31B` and `Qwen3.5-122B-A10B` (`UD-Q4_K_XL`, 128 GB+) | ~0.6–1.0 s       |

_On 64 GB+, try `f16` KV cache and `mlx-lm` / `vllm-mlx`._

```bash
# Already supported with no code changes:
LLM_KV_TYPE=f16 LLM_REPO=unsloth/gemma-4-26B-A4B-it-GGUF:Q8_0 bun run local-ai
bun run eval-translation --spawn --preset gemma4-26b-a4b --hf unsloth/gemma-4-26B-A4B-it-GGUF:Q8_0 --label gemma4-26b-q8 --suite all --runs 3 --out /tmp/eval-gemma4-26b-q8.json
```

---

## Priority 4 — Multi-Language Support (Beyond KO ↔ EN)

The app remains **Korean → English** first, with support to add more languages later. Core wire/UI scaffolding already handles >2 languages (`SUPPORTED_LANGUAGES` in [protocol.ts](../src/shared/protocol.ts), `bcp47` voice lookup in [tts.ts](../src/client/lib/tts.ts), and `<select>` dropdowns in [HostView.tsx](../src/client/components/HostView.tsx)).

1. **Language packs ([ai.ts](../src/shared/ai.ts)):** Split hardcoded KO/EN logic into per-language configs — Bible/church glossaries (e.g. Spanish, Mandarin, Japanese, Vietnamese), matching rules, and language-specific rules in `buildSermonTranslationMessages`, `isIncompleteClause`, and `computeMaxTranslationTokens`.
2. **UI localization ([i18n.ts](../src/client/lib/i18n.ts)):** Add dictionaries beyond `en` and `ko`.
3. **Model & voice checks:** Verify off-the-shelf STT, LLM, and phone `speechSynthesis` quality per language (no fine-tuning).
4. **Eval suites (`scripts/`):** Add per-language sermon dev/holdout fixtures before enabling defaults.
5. **Later — multi-target rooms:** Optionally fan out one sermon into multiple listener languages at once.

---

## Priority 5 — Offline / Local-LAN Relay Mode

Optional for sanctuaries without reliable internet; normal churches should keep the Cloudflare HTTPS relay (Wake Lock, PWA, QR codes). Audio already stays local — only caption text uses the relay.

- **Today's zero-code run:** Pre-cache models (`bun run local-ai`), then boot offline with `OFFLINE=1 bun run local-ai` (or local `-m` paths via `LLM_MODEL` / `STT_MODEL`). Use a dedicated Wi-Fi router (client isolation OFF, booth on Ethernet) and run `bun run build && bunx wrangler dev --ip 0.0.0.0 --port 8787`. Print Wi-Fi + `http://<booth-lan-ip>:8787/r/sunday` QR codes (plain HTTP skips Wake Lock / PWA install).
- **Future code upgrades:** Add a tiny `Bun.serve` LAN relay (drop Wrangler), bundled `silero-vad`, and a configurable QR base URL in [HostView.tsx](../src/client/components/HostView.tsx).

---

## Evaluated & Ruled Out

- **Model fine-tuning / LoRA adapters:** Excluded by design — prompt tuning, inference tuning, and off-the-shelf models only.
- **Whisper (`whisper-large-v3-turbo` / `whisper-large-v3`):** Removed to standardize on **Cohere Transcribe 2.0** everywhere (single `llama.cpp` local engine, ~3.25× faster & ~1.1 GB smaller in Browser WebGPU, better sanctuary harsh-noise accuracy).
- **`onnx-community/Qwen3.5-4B-ONNX-OPT` (Browser MT candidate):** Despite smaller footprint (`6,966 MB`), scored `82/96 (85.4%)` overall / `22/29 (75.9%)` EN→KO, inserted spaces inside Korean refs (`로마서 8 장 28 절`, `7 시 00 분`), dropped numbers (`3층`), and ran slower (`1,048 ms` vs `765 ms` with KV reuse).
- **`onnx-community/gemma-4-E2B-it-ONNX` (Browser MT candidate):** Fast (`614 ms` mean / `263 ms` TTFT), but scored `81/96 (84.4%)` overall / `24/29 (82.8%)` EN→KO, leaked prior context onto `en-01`, and spelled out Bible refs and numbers (`chapter 2, verses 8 and 9`, `twelve thousand`, `오전 열한시`).
- **`TranslateGemma 3 27B`:** Dense/slower; lacks sermon topic, context, pro-drop, and typo repair.
- **`Qwen3-ASR 1.7B`:** Weak in harsh noise (`8.86%` KO / `16.67%` EN); leaked `嗯。` on silence.
- **Korean-only Whisper fine-tunes:** Hurt English accuracy in bidirectional services.
- **Non-commercial Korean 30B+ (`Kanana-2`, `EXAONE 4.0`, `Solar Pro 2`):** Licensing restricts default presets.
- **`HY-MT1.5-1.8B` as a shipped preset:** Tencent's HY-MT1.5 license explicitly excludes South Korea, the EU, and the UK (kept benchmark-only).
- **Smartphone Browser WebGPU "Light" preset (sub-4B ONNX):** `onnxruntime-web` holds weights in both WASM linear memory and WebGPU buffers (`~3.5–3.9×` disk size: `5.2–5.4 GB` `phys_footprint` even for `624 MB` `Whisper Small + Qwen3-0.6B-OPT` and `6.5–7.0 GB` for `1.86 GB` `Whisper Turbo q4f16 + Qwen3.5-2B-OPT`), exceeding iOS Safari's swapless `~1.5–2.5 GB` Jetsam tab cap on iPhones while sub-4B models drop sermon fidelity (`Qwen3.5-2B-OPT` `59.4%` Det-Pass / `45.5` Holdout `chrF++`; `≤1.5B` models `0–41.7%`; `Whisper Small` `7.26%` Serm KO CER — see [Benchmarks](./benchmark.md)).
