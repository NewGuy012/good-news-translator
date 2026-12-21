import { watch } from "node:fs";
import { join } from "node:path";
import { buildAll } from "./build.ts";

const ROOT = join(import.meta.dir, "..");

await buildAll({ dev: true });

let timer: Timer | null = null;
let building = false;
let pending = false;

async function rebuild(): Promise<void> {
  if (building) {
    pending = true;
    return;
  }
  building = true;
  try {
    await buildAll({ dev: true });
  } catch (error) {
    console.error("Rebuild error:", error);
  } finally {
    building = false;
    if (pending) {
      pending = false;
      void rebuild();
    }
  }
}

function scheduleRebuild(): void {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    void rebuild();
  }, 150);
}

const watchers = ["src", "public"].map((dir) =>
  watch(join(ROOT, dir), { recursive: true }, scheduleRebuild),
);
watchers.push(watch(join(ROOT, "index.html"), scheduleRebuild));

const wrangler = Bun.spawn(["bunx", "wrangler", "dev"], {
  cwd: ROOT,
  stdin: "inherit",
  stdout: "inherit",
  stderr: "inherit",
});

function cleanup(): void {
  if (timer) clearTimeout(timer);
  for (const watcher of watchers) watcher.close();
  wrangler.kill();
}

process.on("SIGINT", () => {
  cleanup();
  process.exit(130);
});
process.on("SIGTERM", () => {
  cleanup();
  process.exit(143);
});

const exitCode = await wrangler.exited;
cleanup();
process.exit(exitCode);
