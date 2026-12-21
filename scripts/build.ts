import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { basename, join } from "node:path";

const ROOT = join(import.meta.dir, "..");
const DIST = join(ROOT, "dist");
const DIST_CLIENT = join(DIST, "client");
const PUBLIC_DIR = join(ROOT, "public");

function assertSuccess(label: string, result: Bun.BuildOutput): void {
  if (result.success) return;
  console.error(`Build failed (${label}):`);
  for (const log of result.logs) {
    console.error(log);
  }
  process.exit(1);
}

export async function buildAll(options?: { dev?: boolean }): Promise<void> {
  const dev = options?.dev ?? false;
  const start = performance.now();

  rmSync(DIST, { recursive: true, force: true });
  mkdirSync(DIST_CLIENT, { recursive: true });

  const [appBuild, aiWorkerBuild, workletBuild, swBuild, workerBuild] =
    await Promise.all([
      Bun.build({
        entrypoints: [join(ROOT, "src/client/main.tsx")],
        outdir: DIST_CLIENT,
        target: "browser",
        format: "esm",
        naming: dev ? "app.[ext]" : "app-[hash].[ext]",
        publicPath: "/",
        minify: !dev,
        sourcemap: dev ? "inline" : "none",
        define: {
          "process.env.NODE_ENV": JSON.stringify(
            dev ? "development" : "production",
          ),
        },
      }),
      Bun.build({
        entrypoints: [join(ROOT, "src/client/workers/ai.worker.ts")],
        outdir: DIST_CLIENT,
        target: "browser",
        format: "esm",
        naming: "ai-worker.js",
        minify: !dev,
        sourcemap: dev ? "inline" : "none",
      }),
      Bun.build({
        entrypoints: [join(ROOT, "src/client/workers/pcm-worklet.ts")],
        outdir: DIST_CLIENT,
        target: "browser",
        format: "esm",
        naming: "pcm-worklet.js",
        minify: !dev,
      }),
      Bun.build({
        entrypoints: [join(ROOT, "src/client/sw.ts")],
        outdir: DIST_CLIENT,
        target: "browser",
        format: "esm",
        naming: "sw.js",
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

  assertSuccess("client app", appBuild);
  assertSuccess("ai worker", aiWorkerBuild);
  assertSuccess("pcm worklet", workletBuild);
  assertSuccess("service worker", swBuild);
  assertSuccess("cloudflare worker", workerBuild);

  const jsEntry = appBuild.outputs.find(
    (out) => out.kind === "entry-point" && out.path.endsWith(".js"),
  );
  const cssFiles = appBuild.outputs
    .filter((out) => out.path.endsWith(".css"))
    .map((out) => basename(out.path));
  if (!jsEntry) {
    throw new Error("Client build did not emit an entry JS bundle.");
  }

  const template = await Bun.file(join(ROOT, "index.html")).text();
  const cssTags = cssFiles
    .map((file) => `\t\t<link rel="stylesheet" href="/${file}" />`)
    .join("\n");
  const html = template
    .replace("</head>", `${cssTags}\n\t</head>`)
    .replace(
      '<script type="module" src="/src/client/main.tsx"></script>',
      `<script type="module" src="/${basename(jsEntry.path)}"></script>`,
    );
  await Bun.write(join(DIST_CLIENT, "index.html"), html);

  if (existsSync(PUBLIC_DIR)) {
    cpSync(PUBLIC_DIR, DIST_CLIENT, { recursive: true });
  }

  const elapsed = (performance.now() - start).toFixed(0);
  console.log(
    `Built client + worker (${dev ? "dev" : "prod"}) in ${elapsed}ms`,
  );
}

if (import.meta.main) {
  await buildAll({ dev: process.argv.includes("--dev") });
}
