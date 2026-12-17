import { basename, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build, type Plugin } from "vite";
import { defineConfig } from "vitest/config";
import { BalancedShards } from "./tests/setup/shards";

const root = fileURLToPath(new URL(".", import.meta.url));
const NODE_WORKER = "?nodeWorker";

/**
 * Gives each test file a temporary HOME and refuses its writes under the real
 * one; the evaluation's configs use it too.
 */
export const HOME_GUARD = join(root, "tests/setup/home.ts");

/** Fails a test whose scripted model was asked a judge's question it had no reply for. */
const UNSCRIPTED_JUDGES = join(root, "tests/setup/judges.ts");

/** Gives a wait that names no limit the suite's, in place of Vitest's one second (#3000). */
const WAITS = join(root, "tests/setup/waits.ts");

/**
 * electron-vite builds `import start from "./worker?nodeWorker"` into a separate
 * chunk and a function that starts it on a worker thread. Vitest can't run a
 * TypeScript worker, so this plugin does the same for tests: it bundles the
 * worker with Vite into node_modules/.cache (where its npm imports still
 * resolve) and returns a function that starts the bundle. The evaluation's
 * config (eval/vitest.config.ts) uses it too.
 */
export function nodeWorkers(): Plugin {
  const outDir = join(root, "node_modules/.cache/incarnamind-test-workers");
  return {
    name: "incarnamind:node-workers-for-tests",
    enforce: "pre",
    async resolveId(source, importer) {
      if (!source.endsWith(NODE_WORKER)) return null;
      const entry = await this.resolve(source.slice(0, -NODE_WORKER.length), importer, {
        skipSelf: true,
      });
      return entry && `${entry.id}${NODE_WORKER}`;
    },
    async load(id) {
      if (!id.endsWith(NODE_WORKER)) return null;
      const entry = id.slice(0, -NODE_WORKER.length);
      const fileName = `${basename(entry, extname(entry))}.mjs`;
      const output = await build({
        configFile: false,
        root,
        logLevel: "warn",
        build: {
          ssr: entry,
          outDir,
          emptyOutDir: false,
          minify: false,
          sourcemap: "inline",
          rollupOptions: { output: { format: "es", entryFileNames: fileName } },
        },
      });
      for (const result of Array.isArray(output) ? output : [output]) {
        if (!("output" in result)) continue;
        for (const chunk of result.output) {
          if (chunk.type === "chunk")
            for (const module of chunk.moduleIds) this.addWatchFile(module);
        }
      }
      return [
        `import { Worker } from "node:worker_threads";`,
        `export default (options) => new Worker(${JSON.stringify(join(outDir, fileName))}, options);`,
      ].join("\n");
    },
  };
}

export default defineConfig({
  plugins: [nodeWorkers()],
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
    setupFiles: [HOME_GUARD, UNSCRIPTED_JUDGES, WAITS],
    // Tests wait for states, not times: a limit only catches a hang. Vitest's 5 s default failed
    // tests that were merely slow on a loaded CI runner. Match `WAIT_LIMIT_MS` in tests/setup/waits.ts
    // for `expect.poll`, which does not go through `vi.waitFor` (#3000, #4159).
    testTimeout: 30_000,
    hookTimeout: 30_000,
    expect: { poll: { timeout: 20_000 } },
    sequence: { sequencer: BalancedShards },
  },
});
