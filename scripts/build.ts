import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";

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
				entrypoints: [join(ROOT, "index.html")],
				outdir: DIST_CLIENT,
				target: "browser",
				format: "esm",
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

	if (existsSync(PUBLIC_DIR)) {
		cpSync(PUBLIC_DIR, DIST_CLIENT, { recursive: true });
	}

	const elapsed = (performance.now() - start).toFixed(0);
	console.log(`Built client + worker (${dev ? "dev" : "prod"}) in ${elapsed}ms`);
}

if (import.meta.main) {
	await buildAll({ dev: process.argv.includes("--dev") });
}
