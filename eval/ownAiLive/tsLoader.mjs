import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { basename, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildSync, transformSync } from "esbuild";

const WORKER_CACHE = fileURLToPath(
  new URL("../../node_modules/.cache/incarnamind-live-workers", import.meta.url),
);

const RESERVED = new Set([
  "await",
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "debugger",
  "default",
  "delete",
  "do",
  "else",
  "enum",
  "export",
  "extends",
  "false",
  "finally",
  "for",
  "function",
  "if",
  "implements",
  "import",
  "in",
  "instanceof",
  "interface",
  "let",
  "new",
  "null",
  "of",
  "package",
  "private",
  "protected",
  "public",
  "return",
  "static",
  "super",
  "switch",
  "this",
  "throw",
  "true",
  "try",
  "type",
  "typeof",
  "var",
  "void",
  "while",
  "with",
  "yield",
]);

/** `--transcript-as-file`: no Transcript fits the request, so the AI reads its file (#3602). */
const TRANSCRIPT_AS_FILE = process.argv.includes("--transcript-as-file");
const TRANSCRIPT_LIMIT = /transcriptPreload: [\d_]+/g;

function sourceOf(file) {
  const source = readFileSync(file, "utf8");
  if (!TRANSCRIPT_AS_FILE || !file.replaceAll("\\", "/").endsWith("/src/core/agents/hostResultLimits.ts")) return source;
  if (!TRANSCRIPT_LIMIT.test(source)) throw new Error(`${file} has no transcriptPreload to lower.`);
  return source.replace(TRANSCRIPT_LIMIT, "transcriptPreload: 1");
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith("?nodeWorker")) {
      const target = specifier.slice(0, -"?nodeWorker".length);
      for (const suffix of ["", ".ts", ".tsx", "/index.ts", ".js"]) {
        try {
          const resolved = nextResolve(`${target}${suffix}`, context);
          return { ...resolved, url: `${resolved.url}?nodeWorker`, shortCircuit: true };
        } catch {
          // Try next suffix.
        }
      }
    }
    if (specifier.endsWith("?raw")) {
      const resolved = nextResolve(specifier.slice(0, -4), context);
      return { ...resolved, url: `${resolved.url}?raw`, shortCircuit: true };
    }
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      const code = error && typeof error === "object" && "code" in error ? error.code : null;
      if (code !== "ERR_MODULE_NOT_FOUND" && code !== "ERR_UNSUPPORTED_DIR_IMPORT") {
        throw error;
      }
      const relative =
        specifier === "." ||
        specifier === ".." ||
        specifier.startsWith("./") ||
        specifier.startsWith("../");
      const base = specifier.endsWith("/") ? specifier.slice(0, -1) : specifier;
      const suffixes = relative
        ? [".ts", ".tsx", "/index.ts", "/index.tsx", ".js", "/index.js"]
        : [".js", "/index.js", ".mjs"];
      for (const suffix of suffixes) {
        try {
          return nextResolve(`${base}${suffix}`, context);
        } catch {
          // Try next suffix.
        }
      }
      throw error;
    }
  },
  load(url, context, nextLoad) {
    if (url.endsWith("?nodeWorker")) {
      const entryUrl = url.slice(0, -"?nodeWorker".length);
      const entry = fileURLToPath(entryUrl);
      mkdirSync(WORKER_CACHE, { recursive: true });
      const result = buildSync({
        entryPoints: [entry],
        bundle: true,
        write: false,
        platform: "node",
        format: "cjs",
        target: "node22",
        packages: "external",
        define: { "import.meta.url": JSON.stringify(entryUrl) },
        logLevel: "silent",
      });
      const contents = result.outputFiles[0]?.contents;
      if (!contents) {
        throw new Error(`esbuild produced no output for worker ${entry}`);
      }
      // Content-addressed + atomic publish so concurrent tsLoader processes never truncate a
      // worker bundle in place while another process's Worker thread is loading it (#1741).
      const hash = createHash("sha256")
        .update(entry)
        .update("\0")
        .update(contents)
        .digest("hex")
        .slice(0, 16);
      const outFile = join(WORKER_CACHE, `${basename(entry, extname(entry))}-${hash}-v3.cjs`);
      if (!existsSync(outFile)) {
        const tmpFile = `${outFile}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
        try {
          writeFileSync(tmpFile, contents);
          renameSync(tmpFile, outFile);
        } catch (error) {
          try {
            unlinkSync(tmpFile);
          } catch {
            // Best-effort cleanup of temp file.
          }
          if (!existsSync(outFile)) throw error;
        }
      }
      return {
        format: "module",
        source: `import { Worker } from "node:worker_threads";\nexport default (options) => new Worker(${JSON.stringify(outFile)}, options);\n`,
        shortCircuit: true,
      };
    }
    if (url.endsWith("?raw")) {
      const text = readFileSync(fileURLToPath(url.slice(0, -4)), "utf8");
      return { format: "module", source: `export default ${JSON.stringify(text)};`, shortCircuit: true };
    }
    if (url.startsWith("file:") && url.endsWith(".json") && !url.includes("/node_modules/")) {
      const data = JSON.parse(readFileSync(fileURLToPath(url), "utf8"));
      const lines = [`const data = ${JSON.stringify(data)};`, "export default data;"];
      if (data && typeof data === "object" && !Array.isArray(data)) {
        for (const key of Object.keys(data)) {
          if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key) && !RESERVED.has(key)) {
            lines.push(`export const ${key} = data[${JSON.stringify(key)}];`);
          }
        }
      }
      return { format: "module", source: lines.join("\n"), shortCircuit: true };
    }
    if (url.startsWith("file:") && (url.endsWith(".ts") || url.endsWith(".tsx"))) {
      const file = fileURLToPath(url);
      const { code } = transformSync(sourceOf(file), {
        loader: url.endsWith(".tsx") ? "tsx" : "ts",
        jsx: "automatic",
        format: "esm",
        target: "node22",
        sourcefile: file,
      });
      return { format: "module", source: code, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});
