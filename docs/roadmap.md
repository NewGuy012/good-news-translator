# Roadmap

Planned upgrades in priority order — **Korean → English** first, followed by the committed **Mac Studio M5 Max (64 GB)** booth machine, additional languages, and optional offline LAN mode. All quality work uses **prompt tuning, inference tuning, and off-the-shelf models only** (no fine-tuning — see [Architecture](./architecture.md#booth-ai-pipeline)).

> See also: [README](../README.md) · [Architecture](./architecture.md) · [Benchmarks](./benchmark.md)

## Overview

| Priority | Upgrade                                         | Mode            | Status / Trigger                                                   |
| -------- | ----------------------------------------------- | --------------- | ------------------------------------------------------------------ |
| **P1**   | Faster, smaller Browser STT (`Cohere 2.0 Nano`) | Browser WebGPU  | **Done** (bump `@huggingface/transformers` on `4.4.0` GA)          |
| **P2**   | Prompt, glossary & KV-cache tuning (`Qwen3-4B`) | Browser / Local | **Done** (`288/288` Gemma 4, `95.8%` WebGPU Qwen3-4B, `−53%` TTFT) |
| **P3**   | Mac Studio M5 Max (64 GB) Local Server upgrades | Local Server    | **Next** — on arrival (18-core CPU, 40-core GPU, 614 GB/s)         |
| **P4**   | Multi-language support (beyond KO ↔ EN)         | All             | When adding additional church languages                            |
| **P5**   | Offline / Local-LAN relay mode                  | Local / LAN     | For sanctuaries without reliable internet                          |
| **Exp.** | Opt-in `Gemma 4 26B-A4B` WebGPU preset          | Browser WebGPU  | **Waiting** — official `onnx-community` export (`32 GB+` desktops) |

---

## Priority 3 — Mac Studio Upgrades (`M5 Max`, 64 GB)

Applies to **Local Server** mode only (Browser mode remains bounded by WebGPU / ONNX limits). Target booth hardware is an **Apple Mac Studio M5 Max** (**18-core CPU, 40-core GPU, 64 GB unified memory, 614 GB/s** — `2×` the M5 Pro's `307 GB/s`) co-hosting **OBS, ProPresenter, recording, browser, and optional LAN relay (P5)**.

To leave safe margin for co-hosted AV apps inside macOS's default wired limit (typically `~48–50+ GB` on 64 GB — verify via `sysctl vm.global_user_wire_limit` on arrival), cap total AI wired memory at **`~32–36 GB`** (`~29–33 GB` LLM budget after `Cohere 2.0 Q8_0` GPU `~2.5 GB` + `Supertonic 3` hybrid WebGPU `~0.45 GB`).

### Target Hardware & Candidate Models

| Machine / Role                             | Memory / BW      | Recommended / Candidate Models                                                                                                                                       | Est. MT Latency (E2E)¹                                  | Notes                                                                         |
| ------------------------------------------ | ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- | ----------------------------------------------------------------------------- |
| **M5 Pro** _(measured baseline)_           | 24 GB / 307 GB/s | `Gemma 4 26B-A4B` (`UD-Q2_K_XL`, `q8_0` KV) + `Cohere 2.0` (`Q8_0`, GPU, `Balanced`)                                                                                 | `0.45 s` (`~1.2 s` w/ 550 ms Local VAD)²                | All-GPU, `~2.6 GB` wired headroom under `19.6 GB` cap (`~14.1 GB` w/ GPU TTS) |
| **M5 Max** _(booth target, 18c/40c)_       | 64 GB / 614 GB/s | **`Gemma 4 26B-A4B`**: `UD-IQ4_XS` (`Best`, `~17.2 GB` w/ STT+TTS), `UD-Q6_K_XL` (`23.3 GB` file / `~27 GB` est.), or **`Q8_0`** (`26.9 GB` file / `~30–31 GB` est.) | `~0.25–0.40 s` est. (`~0.9–1.1 s` E2E)                  | Primary 4–8 bit candidates; fits `~32–36 GB` co-hosted ceiling comfortably    |
| **M5 Max** _(A/B larger-model candidates)_ | 64 GB / 614 GB/s | **`Gemma 4 31B`** (`UD-Q4_K_XL` `~17.2 GB` file; opt. `UD-Q6_K_XL` `~27.5 GB`), **`Qwen3.5-35B-A3B`** (`UD-Q4_K_XL` `~22.2 GB` file), or **`Qwen4-35B-A3B`**³        | `~0.6–0.9 s` est. (31B) / `~0.25–0.40 s` est. (35B MoE) | Keep `Cohere 2.0 Q8_0` (already beats `BF16` in [Benchmarks](./benchmark.md)) |

¹ M5 Max latency and non-`UD-IQ4_XS` wired figures are pre-benchmark estimates (actual speedup over M5 Pro will be `<2×` due to fixed dispatch/prefill overhead). E2E uses `LOCAL_VAD_OPTIONS.silenceHangMs = 550 ms` ([vad.ts](../src/shared/vad.ts)).
² [Benchmarks](./benchmark.md) reports `~1.4 s` using the Browser `700 ms` VAD hang; with Local Server's `550 ms` hang, `Balanced` is `~1.2 s`.
³ `Qwen4-35B-A3B` adds a `~20B` n-gram/Engram table (`~11.5 GB`, SSD-offloadable via `--ple` / `--lazy-mode`, not yet wired into [local-ai.ts](../scripts/local-ai.ts)); when A/B testing, check wired RAM under the `~32–36 GB` ceiling and verify KO↔EN script purity with thinking off (reported Chinese character leakage) alongside Holdout `chrF++` and latency.

_Excluded from the co-hosted 64 GB budget:_ `Qwen3.5-35B-A3B Q8_0` (`~36.9 GB` raw weights), `Qwen3.5-35B-A3B UD-Q6_K_XL` (`~32.1 GB` raw weights), `Gemma 4 31B Q8_0` (`~32.6 GB` raw weights), and `Qwen3.5-122B-A10B` (`128 GB+`).

### Zero-Code Upgrades Available Today

[local-ai.ts](../scripts/local-ai.ts) already auto-selects `best` (`Gemma 4 26B-A4B UD-IQ4_XS` + `Cohere 2.0 Q8_0` + `Supertonic 3` GPU) on `≥32 GiB` Macs and supports swapping quantizations, models, and `f16` KV cache via environment variables. Because `Gemma 4 26B-A4B` already scores `100%` deterministic pass (`288/288` in [Benchmarks](./benchmark.md)), evaluate larger models/quants on Holdout `chrF++`, blind judge quality, and latency before changing defaults:

```bash
# Run Gemma 4 26B-A4B Q8_0 with f16 KV cache:
LLM_KV_TYPE=f16 LLM_REPO=unsloth/gemma-4-26B-A4B-it-GGUF:Q8_0 bun run local-ai

# Benchmark candidate models / quants on the 96-item suite:
bun run eval-translation --spawn --preset gemma4-26b-a4b --hf unsloth/gemma-4-26B-A4B-it-GGUF:Q8_0 --label gemma4-26b-q8 --suite all --runs 3 --out /tmp/eval-gemma4-26b-q8.json
```

### Arrival Benchmark Sequence

1. **System & baseline check:** Record `sysctl vm.global_user_wire_limit` and run `best` (`UD-IQ4_XS` + `Cohere 2.0 Q8_0` + `Supertonic 3` GPU) under simulated OBS + ProPresenter + recording load to establish real M5 Max latency, wired headroom, and thermal stability.
2. **Zero-code 26B precision sweep:** Benchmark `Gemma 4 26B-A4B` `UD-Q6_K_XL` and `Q8_0` (with `q8_0` vs `f16` KV cache) on the 96-item suite (`--runs 3`) against the `288/288` / `72.9` HO `chrF++` baseline.
3. **Larger-model A/B matrix:** Test `Gemma 4 31B` (`UD-Q4_K_XL`, then optional `UD-Q6_K_XL` if wired headroom holds), `Qwen3.5-35B-A3B` (`UD-Q4_K_XL`), and `Qwen4-35B-A3B` (once `--ple` / `--lazy-mode` is tested). Keep a winner only if Holdout `chrF++` / blind judge quality clearly improves without breaking the `~32–36 GB` ceiling or live latency budget.
4. **Runtime & serving experiments:** Test the `M5 Max` backend/flag upgrades below once the winning model is chosen.

### Potential Improvements Unlocked on `M5 Max` (64 GB)

- **Native Apple MLX backend (`mlx-lm` / `vllm-mlx`):** Benchmark MLX OpenAI-compatible serving on the 40-core M5 Max (`614 GB/s`) against `llama-server` for higher memory-bandwidth utilization and prefix caching (drop-in compatible with [host-ai.ts](../src/client/lib/host-ai.ts)).
- **Larger prompt cache & parallel slots ([local-ai.ts](../scripts/local-ai.ts)):** Lift the 24 GB memory caps (`--cache-ram 256`, `-np 1`) to keep both KO→EN and EN→KO system-prompt KV caches hot across direction switches and serve concurrent requests without queuing.
- **Near `~1.0 s` pause-to-caption:** `LOCAL_VAD_OPTIONS.silenceHangMs` is already **`550 ms`** in [vad.ts](../src/shared/vad.ts) (`700 ms` is Browser WebGPU), so faster M5 Max STT + MT puts `~0.9–1.05 s` E2E in reach without lowering hang time further (only revisit `<550 ms` if real sanctuary tests show margin with `0` spurious splits).
- **Live translated interim captions (parallel slots):** [protocol.ts](../src/shared/protocol.ts) already carries `translatedText` on `interim` frames and Local Server streams SSE draft translations during live sentences; fast parallel slots reduce contention between live drafts and final commits across multi-language fan-out.
- **Parallel multi-language fan-out (pairs with P4):** Translate a single sermon into multiple listener languages concurrently (`-np 4+`) off one STT pass instead of queuing languages serially.
- **Richer cached sermon context:** Faster prefill allows A/B testing larger `MAX_SERMON_NOTES_LENGTH` (e.g., fuller sermon outlines/scripture in the static cached `system` prompt) or `MAX_CONTEXT_SEGMENTS > 1` (gating on `eval-translation` to ensure zero context bleed).
- **Single-box AV booth:** Spare unified RAM, dedicated media engines, and thermal headroom let one 64 GB M5 Max run Local AI alongside OBS/ProPresenter/recording and the optional LAN relay (P5) without stalls.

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
