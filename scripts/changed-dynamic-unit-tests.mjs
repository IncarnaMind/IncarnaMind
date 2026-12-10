// Finds unit test files (tests/**/*.test.ts) that reach any changed file through a non-literal
// dynamic import(expr) call, such as `const viewPath = "..."; await import(viewPath)`.
//
// Vitest's `--changed` follows static imports and literal `import("...")` calls, but misses
// component tests that hide a `.tsx` path in a variable so `tsconfig.node.json` (no DOM lib) does
// not pull renderer DOM code into the Node typecheck.
//
// Usage: git diff --name-only HEAD^1 HEAD | node scripts/changed-dynamic-unit-tests.mjs
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, extname, join, posix, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const DEFAULT_ROOT = fileURLToPath(new URL("..", import.meta.url));
const SOURCE_EXTENSIONS = new Set([".ts", ".tsx", ".mts", ".cts", ".mjs", ".cjs", ".js", ".jsx"]);
const RESOLVE_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".mjs", ".cjs", ".js", ".jsx"];
const UNIT_TEST_PATTERN = /^tests\/.*\.test\.ts$/;

function toPosix(filePath) {
  return filePath.split(sep).join("/");
}

/**
 * Replaces JS/TS line and block comments with spaces while keeping string and template literals
 * intact, so commented-out imports or doc comments do not create false edges.
 */
export function stripComments(source) {
  let out = "";
  let i = 0;
  const len = source.length;
  while (i < len) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === "/" && next === "/" && source[i - 1] !== "\\") {
      i += 2;
      while (i < len && source[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && next === "*" && source[i - 1] !== "\\") {
      i += 2;
      while (i < len && !(source[i] === "*" && source[i + 1] === "/")) {
        out += source[i] === "\n" ? "\n" : " ";
        i++;
      }
      i += 2;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      const quote = ch;
      out += ch;
      i++;
      while (i < len) {
        const c = source[i];
        out += c;
        i++;
        if (c === "\\") {
          if (i < len) {
            out += source[i];
            i++;
          }
          continue;
        }
        // Single- and double-quoted strings cannot span unescaped newlines, so a quote inside a
        // regex literal (e.g. /'/) never eats subsequent lines.
        if (c === quote || (quote !== "`" && c === "\n")) break;
      }
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

function walkFiles(rootDir, subDir, codeFiles, existingFiles) {
  const dir = join(rootDir, subDir);
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = subDir ? `${subDir}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === ".git") continue;
      walkFiles(rootDir, rel, codeFiles, existingFiles);
    } else if (entry.isFile()) {
      existingFiles.add(rel);
      if (SOURCE_EXTENSIONS.has(extname(entry.name))) codeFiles.push(rel);
    }
  }
}

/** Resolves a relative import specifier against `fromFile` using `existingFiles`. */
function resolveRelativeSpecifier(rootDir, fromFile, rawSpecifier, existingFiles) {
  const cleaned = rawSpecifier.split(/[?#]/, 1)[0] ?? "";
  if (!cleaned.startsWith("./") && !cleaned.startsWith("../")) return null;
  const relBase = toPosix(relative(rootDir, resolve(rootDir, dirname(fromFile), cleaned)));
  if (relBase.startsWith("../") || relBase === "..") return null;
  const base = posix.normalize(relBase);
  if (existingFiles.has(base)) return base;
  const ext = extname(base);
  if (ext === ".js" || ext === ".jsx" || ext === ".mjs") {
    const stem = base.slice(0, -ext.length);
    for (const alt of [".ts", ".tsx", ".mts"]) {
      const candidate = `${stem}${alt}`;
      if (existingFiles.has(candidate)) return candidate;
    }
  }
  if (!ext) {
    for (const suffix of RESOLVE_EXTENSIONS) {
      const candidate = `${base}${suffix}`;
      if (existingFiles.has(candidate)) return candidate;
    }
    for (const suffix of RESOLVE_EXTENSIONS) {
      const candidate = `${base}/index${suffix}`;
      if (existingFiles.has(candidate)) return candidate;
    }
  }
  return null;
}

function extractStaticAndLiteralSpecifiers(stripped) {
  const specs = new Set();
  for (const m of stripped.matchAll(/\bfrom\s*["']([^"']+)["']/g)) {
    if (m[1]) specs.add(m[1]);
  }
  for (const m of stripped.matchAll(/(?:^|[\n;])\s*import\s*["']([^"']+)["']/g)) {
    if (m[1]) specs.add(m[1]);
  }
  for (const m of stripped.matchAll(/(?<![.\w$])import\s*\(\s*["']([^"']+)["']\s*\)/g)) {
    if (m[1]) specs.add(m[1]);
  }
  return specs;
}

function hasNonLiteralDynamicImport(stripped) {
  for (const m of stripped.matchAll(/(?<![.\w$])import\s*\(([^)]+)\)/g)) {
    const arg = (m[1] ?? "").trim();
    if (!arg) continue;
    if (/^["'][^"']+["']$/.test(arg)) continue;
    if (/^`[^`$]+`$/.test(arg)) continue;
    return true;
  }
  return false;
}

function extractNonLiteralSpecifiers(stripped, staticSpecs) {
  const bindings = new Map();
  for (const m of stripped.matchAll(
    /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)(?:\s*:\s*[^=]+)?\s*=\s*["']([^"']+)["']/g,
  )) {
    if (m[1] && m[2]) bindings.set(m[1], m[2]);
  }
  const specs = new Set();
  for (const m of stripped.matchAll(/["'](\.\.?\/[^"']+)["']/g)) {
    if (m[1] && !staticSpecs.has(m[1])) specs.add(m[1]);
  }
  for (const m of stripped.matchAll(/`([^`]+)`/g)) {
    const raw = m[1];
    if (!raw || !raw.includes("${")) continue;
    const expanded = raw.replace(
      /\$\{([A-Za-z_$][\w$]*)\}/g,
      (whole, key) => bindings.get(key) ?? whole,
    );
    if ((expanded.startsWith("./") || expanded.startsWith("../")) && !staticSpecs.has(expanded)) {
      specs.add(expanded);
    }
  }
  return specs;
}

function addReverseEdge(map, target, importer) {
  let set = map.get(target);
  if (!set) {
    set = new Set();
    map.set(target, set);
  }
  set.add(importer);
}

/**
 * Returns sorted repo-relative unit test paths (`tests/**\/*.test.ts`) that reach any file in
 * `changedFiles` via at least one non-literal `import(expr)` edge.
 */
export function findDynamicUnitTestsForChanges(changedFiles, rootDir = DEFAULT_ROOT) {
  const normalizedChanged = changedFiles
    .map((f) => posix.normalize(toPosix(f.trim())))
    .filter((f) => f.length > 0 && !f.startsWith("../"));
  if (normalizedChanged.length === 0) return [];

  const codeFiles = [];
  const existingFiles = new Set();
  walkFiles(rootDir, "src", codeFiles, existingFiles);
  walkFiles(rootDir, "tests", codeFiles, existingFiles);

  const staticReverse = new Map();
  const dynamicReverse = new Map();

  for (const file of codeFiles) {
    const stripped = stripComments(readFileSync(join(rootDir, file), "utf8"));
    const staticSpecs = extractStaticAndLiteralSpecifiers(stripped);
    for (const spec of staticSpecs) {
      const target = resolveRelativeSpecifier(rootDir, file, spec, existingFiles);
      if (target) addReverseEdge(staticReverse, target, file);
    }
    if (hasNonLiteralDynamicImport(stripped)) {
      const dynamicSpecs = extractNonLiteralSpecifiers(stripped, staticSpecs);
      for (const spec of dynamicSpecs) {
        const target = resolveRelativeSpecifier(rootDir, file, spec, existingFiles);
        if (target) addReverseEdge(dynamicReverse, target, file);
      }
    }
  }

  const affected = new Set(normalizedChanged);
  const queue = [...normalizedChanged];
  while (queue.length > 0) {
    const current = queue.pop();
    if (!current) continue;
    for (const importer of staticReverse.get(current) ?? []) {
      if (!affected.has(importer)) {
        affected.add(importer);
        queue.push(importer);
      }
    }
  }

  const viaDynamic = new Set();
  const dynamicQueue = [];
  for (const mod of affected) {
    for (const importer of dynamicReverse.get(mod) ?? []) {
      if (!viaDynamic.has(importer)) {
        viaDynamic.add(importer);
        dynamicQueue.push(importer);
      }
    }
  }
  while (dynamicQueue.length > 0) {
    const current = dynamicQueue.pop();
    if (!current) continue;
    for (const map of [staticReverse, dynamicReverse]) {
      for (const importer of map.get(current) ?? []) {
        if (!viaDynamic.has(importer)) {
          viaDynamic.add(importer);
          dynamicQueue.push(importer);
        }
      }
    }
  }

  return [...viaDynamic].filter((file) => UNIT_TEST_PATTERN.test(file)).sort();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const input = readFileSync(0, "utf8");
  const changed = input.split(/\r?\n/).filter(Boolean);
  const tests = findDynamicUnitTestsForChanges(changed);
  if (tests.length > 0) console.log(tests.join("\n"));
}
