import { existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build, type Plugin } from "vite";

const root = fileURLToPath(new URL("../..", import.meta.url));
const NODE_WORKER = "?nodeWorker";

function collectRelativeFiles(baseDir: string, prefix = ""): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(join(baseDir, prefix), { withFileTypes: true })) {
    const rel = prefix ? join(prefix, entry.name) : entry.name;
    if (entry.isDirectory()) files.push(...collectRelativeFiles(baseDir, rel));
    else if (entry.isFile()) files.push(rel);
  }
  return files;
}

/** Publishes staged bundle files into `outDir` via rename, assets first and entry last. */
function publishStagedFiles(stageDir: string, outDir: string, entryFileName: string): void {
  const files = collectRelativeFiles(stageDir).sort((a, b) =>
    a === entryFileName ? 1 : b === entryFileName ? -1 : a.localeCompare(b),
  );
  for (const rel of files) {
    const src = join(stageDir, rel);
    const dest = join(outDir, rel);
    mkdirSync(dirname(dest), { recursive: true });
    try {
      renameSync(src, dest);
    } catch (error) {
      const code =
        error && typeof error === "object" && "code" in error ? String(error.code) : null;
      // On Windows, replacing a file another Worker holds open can fail with EPERM/EBUSY/EACCES.
      if ((code === "EPERM" || code === "EBUSY" || code === "EACCES") && existsSync(dest)) {
        continue;
      }
      throw error;
    }
  }
}

/**
 * Builds a single `?nodeWorker` entry into a private staging directory under `outDir`, then
 * atomically renames each emitted file into place so a concurrent Worker thread never reads a
 * truncated or half-written bundle (exit code 0 or Unexpected end of input).
 */
export async function buildNodeWorker(
  entry: string,
  outDir: string,
): Promise<{
  outFile: string;
  watchFiles: string[];
}> {
  const fileName = `${basename(entry, extname(entry))}.mjs`;
  mkdirSync(outDir, { recursive: true });
  const stageDir = mkdtempSync(join(outDir, `.stage-${process.pid}-`));
  try {
    const output = await build({
      configFile: false,
      root,
      logLevel: "warn",
      build: {
        ssr: entry,
        outDir: stageDir,
        emptyOutDir: false,
        minify: false,
        sourcemap: "inline",
        rollupOptions: { output: { format: "es", entryFileNames: fileName } },
      },
    });
    publishStagedFiles(stageDir, outDir, fileName);
    const watchFiles: string[] = [];
    for (const result of Array.isArray(output) ? output : [output]) {
      if (!("output" in result)) continue;
      for (const chunk of result.output) {
        if (chunk.type === "chunk") watchFiles.push(...chunk.moduleIds);
      }
    }
    return { outFile: join(outDir, fileName), watchFiles };
  } finally {
    rmSync(stageDir, { recursive: true, force: true });
  }
}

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
      const { outFile, watchFiles } = await buildNodeWorker(entry, outDir);
      for (const module of watchFiles) this.addWatchFile(module);
      return [
        `import { Worker } from "node:worker_threads";`,
        `export default (options) => new Worker(${JSON.stringify(outFile)}, options);`,
      ].join("\n");
    },
  };
}
