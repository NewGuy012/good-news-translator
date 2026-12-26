import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { basename, join } from "node:path";

const ROOT = join(import.meta.dir, "..");
const DIST = join(ROOT, "dist");
const DIST_CLIENT = join(DIST, "client");
const PUBLIC_DIR = join(ROOT, "public");

function assertSuccess(label: string, result: Bun.BuildOutput): void {
  if (result.success) return;
  const details = result.logs
    .map((log) => log.message)
    .filter(Boolean)
    .join("\n");
  throw new Error(`Build failed (${label})${details ? `:\n${details}` : "."}`);
}

function findEntryJs(result: Bun.BuildOutput, prefix?: string): string {
  const match = result.outputs.find(
    (out) =>
      out.kind === "entry-point" &&
      out.path.endsWith(".js") &&
      (!prefix || basename(out.path).startsWith(prefix)),
  );
  if (!match) {
    throw new Error(
      `Build did not emit expected JS entry${prefix ? ` (${prefix})` : ""}.`,
    );
  }
  return basename(match.path);
}

export async function buildAll(options?: { dev?: boolean }): Promise<void> {
  const dev = options?.dev ?? false;
  const start = performance.now();

  if (!dev) {
    rmSync(DIST, { recursive: true, force: true });
  }
  mkdirSync(DIST_CLIENT, { recursive: true });

  const [aiWorkersBuild, workletBuild, workerBuild] = await Promise.all([
    Bun.build({
      entrypoints: [
        join(ROOT, "src/client/workers/stt.worker.ts"),
        join(ROOT, "src/client/workers/translate.worker.ts"),
        join(ROOT, "src/client/workers/tts.worker.ts"),
        join(ROOT, "src/client/workers/vad.worker.ts"),
      ],
      outdir: DIST_CLIENT,
      target: "browser",
      format: "esm",
      splitting: true,
      naming: {
        entry: dev ? "[name].[ext]" : "[name]-[hash].[ext]",
        chunk: dev ? "chunk.[name].[hash].[ext]" : "chunk-[hash].[ext]",
      },
      minify: !dev,
      sourcemap: dev ? "inline" : "none",
    }),
    Bun.build({
      entrypoints: [join(ROOT, "src/client/workers/pcm-worklet.ts")],
      outdir: DIST_CLIENT,
      target: "browser",
      format: "esm",
      naming: dev ? "pcm-worklet.[ext]" : "pcm-worklet-[hash].[ext]",
      minify: !dev,
    }),
    Bun.build({
      entrypoints: [join(ROOT, "src/worker/index.ts")],
      outdir: DIST,
      target: "browser",
      format: "esm",
      naming: "worker.js",
      external: ["cloudflare:workers"],
      minify: !dev,
      sourcemap: dev ? "inline" : "external",
    }),
  ]);

  assertSuccess("ai + vad workers", aiWorkersBuild);
  assertSuccess("pcm worklet", workletBuild);
  assertSuccess("cloudflare worker", workerBuild);

  const sttWorkerFile = findEntryJs(aiWorkersBuild, "stt.worker");
  const translateWorkerFile = findEntryJs(aiWorkersBuild, "translate.worker");
  const ttsWorkerFile = findEntryJs(aiWorkersBuild, "tts.worker");
  const vadWorkerFile = findEntryJs(aiWorkersBuild, "vad.worker");
  const pcmWorkletFile = findEntryJs(workletBuild);

  const appBuild = await Bun.build({
    entrypoints: [join(ROOT, "src/client/main.tsx")],
    outdir: DIST_CLIENT,
    target: "browser",
    format: "esm",
    splitting: true,
    naming: {
      entry: dev ? "app.[ext]" : "app-[hash].[ext]",
      chunk: dev ? "app.chunk.[name].[hash].[ext]" : "app-chunk-[hash].[ext]",
    },
    publicPath: "/",
    minify: !dev,
    sourcemap: dev ? "inline" : "none",
    define: {
      "process.env.NODE_ENV": JSON.stringify(
        dev ? "development" : "production",
      ),
      __STT_WORKER_URL__: JSON.stringify(`/${sttWorkerFile}`),
      __TRANSLATE_WORKER_URL__: JSON.stringify(`/${translateWorkerFile}`),
      __TTS_WORKER_URL__: JSON.stringify(`/${ttsWorkerFile}`),
      __VAD_WORKER_URL__: JSON.stringify(`/${vadWorkerFile}`),
      __PCM_WORKLET_URL__: JSON.stringify(`/${pcmWorkletFile}`),
    },
  });
  assertSuccess("client app", appBuild);

  const emittedClientFiles = [
    ...aiWorkersBuild.outputs,
    ...workletBuild.outputs,
    ...appBuild.outputs,
  ]
    .map((out) => basename(out.path))
    .sort();
  const buildHash = new Bun.CryptoHasher("sha256")
    .update(emittedClientFiles.join("|"))
    .digest("hex")
    .slice(0, 12);
  const swCacheName = dev ? "gnt-shell-dev" : `gnt-shell-${buildHash}`;

  const swBuild = await Bun.build({
    entrypoints: [join(ROOT, "src/client/sw.ts")],
    outdir: DIST_CLIENT,
    target: "browser",
    format: "esm",
    naming: "sw.js",
    minify: !dev,
    define: {
      __SW_CACHE_NAME__: JSON.stringify(swCacheName),
    },
  });
  assertSuccess("service worker", swBuild);

  const jsEntryFile = findEntryJs(appBuild);
  const cssFiles = appBuild.outputs
    .filter((out) => out.path.endsWith(".css"))
    .map((out) => basename(out.path));

  const template = await Bun.file(join(ROOT, "index.html")).text();
  const cssTags = cssFiles
    .map((file) => `\t\t<link rel="stylesheet" href="/${file}" />`)
    .join("\n");
  const html = template
    .replace("</head>", `${cssTags}\n\t</head>`)
    .replace(
      '<script type="module" src="/src/client/main.tsx"></script>',
      `<script type="module" src="/${jsEntryFile}"></script>`,
    );
  await Bun.write(join(DIST_CLIENT, "index.html"), html);

  if (existsSync(PUBLIC_DIR)) {
    cpSync(PUBLIC_DIR, DIST_CLIENT, { recursive: true });
  }

  const elapsed = (performance.now() - start).toFixed(0);
  console.log(
    `Built client + worker (${dev ? "dev" : "prod"}, ${swCacheName}) in ${elapsed}ms`,
  );
}

if (import.meta.main) {
  await buildAll({ dev: process.argv.includes("--dev") });
}
