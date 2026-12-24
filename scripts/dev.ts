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
watchers.push(
  watch(ROOT, (_event, filename) => {
    if (filename === "index.html") scheduleRebuild();
  }),
);

const wrangler = Bun.spawn(["bunx", "wrangler", "dev"], {
  cwd: ROOT,
  stdin: "inherit",
  stdout: "inherit",
  stderr: "inherit",
});

let shuttingDown = false;

function closeWatchers(): void {
  if (timer) clearTimeout(timer);
  for (const watcher of watchers) watcher.close();
}

async function shutdown(code: number): Promise<never> {
  if (shuttingDown) {
    wrangler.kill("SIGKILL");
    process.exit(code);
  }
  shuttingDown = true;
  closeWatchers();
  wrangler.kill();
  let exited = false;
  await Promise.race([
    wrangler.exited.then(() => {
      exited = true;
    }),
    Bun.sleep(3_000),
  ]);
  if (!exited) {
    wrangler.kill("SIGKILL");
    await Promise.race([wrangler.exited, Bun.sleep(500)]);
  }
  process.exit(code);
}

process.on("SIGINT", () => void shutdown(130));
process.on("SIGTERM", () => void shutdown(143));

const exitCode = await wrangler.exited;
if (!shuttingDown) {
  closeWatchers();
  process.exit(exitCode);
}
