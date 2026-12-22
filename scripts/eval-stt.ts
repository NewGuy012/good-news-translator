import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import {
  applyHighPass85Hz,
  buildSermonTranslationMessages,
  cleanTranscriptText,
  normalizeAudioForStt,
  validateLocalBaseUrl,
} from "../src/shared/ai.ts";
import { encodeWavMono } from "../src/shared/audio-codec.ts";
import {
  type AudioSample,
  DEFAULT_CACHE_DIR,
  type EvalResultItem,
  type Profile,
  type PromptMode,
  SAMPLE_RATE,
  SERMON_GLOSSARY,
  SERMON_TOPIC,
  type SuiteFilter,
  buildPromptForMode,
  buildSummary,
  hasSentenceEndingPunct,
  loadCustomDir,
  matchExpectedTerm,
  maybePostCorrect,
  percentile,
  prepareDataset,
  printSummary,
  readWavSamples,
  runCompare,
  scoreErrorRate,
} from "./eval-stt-lib.ts";

function parseArgs(argv: string[]) {
  let url = "http://localhost:8081/v1";
  let llmUrl = "";
  let preset = "cohere-transcribe-2.0";
  let promptMode: PromptMode = "app";
  let profile: Profile = "full";
  let suite: SuiteFilter = "all";
  let cacheDir = DEFAULT_CACHE_DIR;
  let customDir = "";
  let outPath = "";
  let showAll = false;
  let prepareOnly = false;
  let rebuildCache = false;
  let hpf = false;
  let normalize = false;
  let postCorrect = false;
  let warmup = 1;
  let runs = 1;
  const extraForm: Record<string, string> = {};
  const comparePaths: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--url" && argv[i + 1]) url = argv[++i];
    else if (arg === "--with-llm" && argv[i + 1]) llmUrl = argv[++i];
    else if (arg === "--preset" && argv[i + 1]) preset = argv[++i];
    else if (arg === "--prompt-mode" && argv[i + 1]) {
      promptMode = argv[++i] as PromptMode;
    } else if (arg === "--profile" && argv[i + 1]) {
      profile = argv[++i] === "fast" ? "fast" : "full";
    } else if (arg === "--suite" && argv[i + 1]) {
      suite = argv[++i] as SuiteFilter;
    } else if (arg === "--cache-dir" && argv[i + 1]) cacheDir = argv[++i];
    else if (arg === "--custom-dir" && argv[i + 1]) customDir = argv[++i];
    else if (arg === "--out" && argv[i + 1]) outPath = argv[++i];
    else if (arg === "--warmup" && argv[i + 1]) warmup = Number(argv[++i]) || 0;
    else if (arg === "--runs" && argv[i + 1]) {
      runs = Math.max(1, Number(argv[++i]) || 1);
    } else if (arg === "--hpf") hpf = true;
    else if (arg === "--normalize") normalize = true;
    else if (arg === "--post-correct") postCorrect = true;
    else if (arg === "--show-all") showAll = true;
    else if (arg === "--prepare") prepareOnly = true;
    else if (arg === "--rebuild-cache") rebuildCache = true;
    else if (arg === "--extra-form" && argv[i + 1]) {
      const pair = argv[++i];
      const eq = pair.indexOf("=");
      if (eq > 0) extraForm[pair.slice(0, eq)] = pair.slice(eq + 1);
    } else if (arg === "--compare") {
      while (argv[i + 1] && !argv[i + 1].startsWith("--")) {
        comparePaths.push(argv[++i]);
      }
    }
  }
  return {
    url,
    llmUrl,
    preset,
    promptMode,
    profile,
    suite,
    cacheDir,
    customDir,
    outPath,
    showAll,
    prepareOnly,
    rebuildCache,
    hpf,
    normalize,
    postCorrect,
    warmup,
    runs,
    extraForm,
    comparePaths,
  };
}

async function detectServerModel(
  baseUrl: string,
  fallback: string,
): Promise<string> {
  try {
    const modelsRes = await fetch(`${baseUrl}/models`, {
      signal: AbortSignal.timeout(5_000),
    });
    if (modelsRes.ok) {
      const data = await modelsRes.json<{ data?: Array<{ id?: unknown }> }>();
      const id = data.data?.[0]?.id;
      if (typeof id === "string" && id.trim()) return id.trim();
    }
    if (modelsRes.status === 404) {
      const healthRes = await fetch(`${new URL(baseUrl).origin}/health`, {
        signal: AbortSignal.timeout(5_000),
      });
      if (healthRes.ok) return fallback;
    }
    throw new Error(`HTTP ${modelsRes.status}`);
  } catch (err) {
    throw new Error(
      `Cannot reach STT server at ${baseUrl}: ${err instanceof Error ? err.message : String(err)}`,
      { cause: err },
    );
  }
}

async function prepareWavBytes(
  sample: AudioSample,
  hpf: boolean,
  normalize: boolean,
): Promise<ArrayBuffer> {
  if (!hpf && !normalize) {
    return Bun.file(sample.wavPath).arrayBuffer();
  }
  let pcm = await readWavSamples(sample.wavPath);
  if (hpf) pcm = applyHighPass85Hz(pcm, SAMPLE_RATE);
  if (normalize) pcm = normalizeAudioForStt(pcm);
  return encodeWavMono(pcm, SAMPLE_RATE);
}

async function runContentionProbe(
  samples: readonly AudioSample[],
  llmBaseUrl: string,
  transcribeFn: (
    sample: AudioSample,
    prompt: string,
  ) => Promise<{ rawText: string; latencyMs: number }>,
  promptMode: PromptMode,
  baselineItems: readonly EvalResultItem[],
): Promise<{ contentionMeanMs: number; contentionDeltaMs: number }> {
  const probe = samples
    .filter((s) => (s.suite === "sermon" || s.suite === "noisy") && s.fast)
    .slice(0, 10);
  if (probe.length === 0) {
    return { contentionMeanMs: 0, contentionDeltaMs: 0 };
  }
  const baseById = new Map(baselineItems.map((r) => [r.id, r.latencyMs]));
  const baselineMean =
    probe.reduce((sum, s) => sum + (baseById.get(s.id) ?? 0), 0) / probe.length;

  const llmPayloads = [
    "오늘 우리가 함께 나눌 본문은 에베소서 2장 8절에서 9절 말씀입니다.",
    "너희는 그 은혜에 의하여 믿음으로 말미암아 구원을 받았으니 하나님의 선물이라.",
    "예수님의 보혈로 우리가 죄사함을 받았습니다.",
    "스바냐 3장 17절에는 너의 하나님 여호와가 너의 가운데 계시니라.",
  ];
  let stopLlm = false;
  const llmLoop = (async () => {
    let idx = 0;
    while (!stopLlm) {
      const text = llmPayloads[idx++ % llmPayloads.length];
      try {
        await fetch(`${llmBaseUrl}/chat/completions`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            messages: buildSermonTranslationMessages({
              text,
              srcLang: "ko",
              tgtLang: "en",
              topic: SERMON_TOPIC,
              glossary: SERMON_GLOSSARY,
            }),
            temperature: 0.15,
            max_tokens: 128,
            chat_template_kwargs: { enable_thinking: false },
          }),
          signal: AbortSignal.timeout(30_000),
        }).then((r) => r.text());
      } catch {
        break;
      }
    }
  })();

  await Bun.sleep(150);
  const latencies: number[] = [];
  for (const sample of probe) {
    const prompt = sample.withPrompt
      ? buildPromptForMode(promptMode, sample.lang, "")
      : "";
    const { latencyMs } = await transcribeFn(sample, prompt);
    latencies.push(latencyMs);
  }
  stopLlm = true;
  await llmLoop;

  const contentionMeanMs =
    latencies.reduce((a, b) => a + b, 0) / latencies.length;
  return {
    contentionMeanMs,
    contentionDeltaMs: contentionMeanMs - baselineMean,
  };
}

async function main(): Promise<void> {
  const args = parseArgs(Bun.argv.slice(2));
  if (args.comparePaths.length > 0) {
    await runCompare(args.comparePaths);
    return;
  }

  let allSamples =
    args.suite === "custom" && args.customDir
      ? await loadCustomDir(args.customDir)
      : await prepareDataset(args.cacheDir, args.rebuildCache);
  if (args.suite !== "custom" && args.customDir) {
    allSamples = [...allSamples, ...(await loadCustomDir(args.customDir))];
  }
  if (args.prepareOnly) return;

  const baseUrl = validateLocalBaseUrl(args.url);
  if (!baseUrl) {
    console.error(`Invalid URL "${args.url}". Use localhost or https://.`);
    process.exit(1);
  }
  const detectedModel = await detectServerModel(baseUrl, args.preset);

  const selected = allSamples.filter(
    (s) =>
      (args.suite === "all" || s.suite === args.suite) &&
      (args.profile === "full" || s.fast === true),
  );
  if (selected.length === 0) {
    console.error(
      `No samples matched suite="${args.suite}" profile="${args.profile}".`,
    );
    process.exit(1);
  }

  const wavCache = new Map<string, ArrayBuffer>();
  const transcribe = async (sample: AudioSample, prompt: string) => {
    let wavBytes = wavCache.get(sample.id);
    if (!wavBytes) {
      wavBytes = await prepareWavBytes(sample, args.hpf, args.normalize);
      wavCache.set(sample.id, wavBytes);
    }
    const form = new FormData();
    form.set(
      "file",
      new Blob([wavBytes], { type: "audio/wav" }),
      `${sample.id}.wav`,
    );
    form.set("language", sample.lang);
    if (prompt) form.set("prompt", prompt);
    form.set("response_format", "json");
    for (const [k, v] of Object.entries(args.extraForm)) {
      form.set(k, v);
    }
    const t0 = performance.now();
    const res = await fetch(`${baseUrl}/audio/transcriptions`, {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(60_000),
    });
    const latencyMs = performance.now() - t0;
    if (!res.ok) {
      throw new Error(
        `HTTP ${res.status} on ${sample.id}: ${(await res.text()).slice(0, 200)}`,
      );
    }
    const data = await res.json<{ text?: unknown }>();
    const rawText = typeof data.text === "string" ? data.text.trim() : "";
    return { rawText, latencyMs };
  };

  for (let w = 0; w < args.warmup; w++) {
    await transcribe(selected[0], "");
  }

  const results: EvalResultItem[] = [];
  let recentSource = "";
  let lastSuiteLang = "";

  for (const sample of selected) {
    const suiteLang = `${sample.suite}:${sample.lang}`;
    if (sample.suite === "sermon") {
      if (lastSuiteLang && lastSuiteLang !== suiteLang) recentSource = "";
    } else if (sample.suite === "edge") {
      recentSource =
        sample.lang === "ko"
          ? "너희는 그 은혜에 의하여 믿음으로 말미암아 구원을 받았으니"
          : "Let us open our Bibles to Romans 8:28.";
    } else {
      recentSource = "";
    }
    lastSuiteLang = suiteLang;

    const prompt = sample.withPrompt
      ? buildPromptForMode(args.promptMode, sample.lang, recentSource)
      : "";

    let rawText = "";
    const runLatencies: number[] = [];
    for (let r = 0; r < args.runs; r++) {
      const out = await transcribe(sample, prompt);
      rawText = out.rawText;
      runLatencies.push(out.latencyMs);
    }
    const latencyMs =
      args.runs > 1 ? percentile(runLatencies, 50) : runLatencies[0];

    const cleanedBase = cleanTranscriptText(rawText, sample.lang);
    const cleanedText = maybePostCorrect(
      cleanedBase,
      sample.lang,
      args.postCorrect,
    );

    if (sample.suite === "sermon" && cleanedText) {
      recentSource = cleanedText;
    }

    const termsMatched: string[] = [];
    const termsMissed: string[] = [];
    for (const spec of sample.expectedTerms ?? []) {
      if (matchExpectedTerm(cleanedText, spec, sample.lang)) {
        termsMatched.push(spec);
      } else {
        termsMissed.push(spec);
      }
    }

    const expectEmpty = sample.expectEmpty === true;
    const scored = expectEmpty
      ? null
      : scoreErrorRate(sample.reference, cleanedText, sample.lang);

    results.push({
      id: sample.id,
      suite: sample.suite,
      tag: sample.tag,
      lang: sample.lang,
      durationSec: sample.durationSec,
      reference: sample.reference,
      rawText,
      cleanedText,
      latencyMs,
      rtfx: sample.durationSec / Math.max(0.001, latencyMs / 1000),
      errorRate: scored ? scored.rate : null,
      edits: scored ? scored.edits : 0,
      subs: scored ? scored.subs : 0,
      dels: scored ? scored.dels : 0,
      ins: scored ? scored.ins : 0,
      refUnits: scored ? scored.refUnits : 0,
      hasPunct: hasSentenceEndingPunct(cleanedText),
      refHasPunct: hasSentenceEndingPunct(sample.reference),
      termsMatched,
      termsMissed,
      termCategory: sample.termCategory,
      acousticTier: sample.acousticTier,
      expectEmpty,
      rawClean: expectEmpty ? rawText === "" : cleanedText !== "",
      appClean: expectEmpty ? cleanedText === "" : cleanedText !== "",
    });
  }

  let contention:
    { contentionMeanMs: number; contentionDeltaMs: number } | undefined;
  if (args.llmUrl) {
    const validatedLlm = validateLocalBaseUrl(args.llmUrl);
    if (!validatedLlm) {
      console.error(`Invalid --with-llm URL "${args.llmUrl}".`);
      process.exit(1);
    }
    contention = await runContentionProbe(
      selected,
      validatedLlm,
      transcribe,
      args.promptMode,
      results,
    );
  }

  const summary = buildSummary({
    preset: args.preset,
    model: detectedModel,
    runtime: "local",
    profile: args.profile,
    promptMode: args.promptMode,
    suite: args.suite,
    hpf: args.hpf,
    normalize: args.normalize,
    postCorrect: args.postCorrect,
    extraForm: args.extraForm,
    url: baseUrl,
    runs: args.runs,
    ...(contention ?? {}),
    items: results,
  });

  printSummary(summary, args.showAll);

  if (args.outPath) {
    await mkdir(dirname(args.outPath), { recursive: true });
    await Bun.write(args.outPath, `${JSON.stringify(summary, null, 2)}\n`);
    console.log(`Saved results to ${args.outPath}`);
  }
}

await main();
