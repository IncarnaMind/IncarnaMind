import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
// The lockfile already installs this parser for Sentry. Comment ranges distinguish TS and JSX
// comments from lookalikes in strings, templates, regular expressions and JSX text.
import { parseSync } from "oxc-parser";

const baselineFile = "scripts/file-length-baseline.json";
const lineBreak = /\r\n?|\n|\u2028|\u2029/u;
const generated = new Set([
  "src/core/documents/commonCharacters.ts",
  "src/core/documents/formats/htmlEntities.ts",
  "src/shared/hanVariants.ts",
]);

function standardLimit(file) {
  if (file.endsWith(".d.ts") || generated.has(file)) return undefined;
  if (file.endsWith(".ts")) return 300;
  if (file.endsWith(".tsx")) return 400;
  return undefined;
}

function countedLines(file, source) {
  const { comments, errors } = parseSync(file, source);
  if (errors.length) throw new Error(`${file}: ${errors[0].message}`);

  let rest = 0;
  const code = [];
  for (const { start, end } of comments) {
    code.push(source.slice(rest, start));
    if (lineBreak.test(source.slice(start, end))) code.push("\n");
    rest = end;
  }
  code.push(source.slice(rest));
  return code.join("").split(lineBreak).filter((line) => line.trim() !== "").length;
}

function oversizedFiles(root) {
  const files = readdirSync(join(root, "src"), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)).split(sep).join("/"))
    .sort();
  const counts = new Map();
  for (const file of files) {
    const limit = standardLimit(file);
    if (limit === undefined) continue;
    const source = readFileSync(join(root, file), "utf8");
    // A file whose physical line count fits cannot exceed the limit once comments are removed.
    if (source.split(lineBreak, limit + 1).length <= limit) continue;
    const count = countedLines(file, source);
    if (count > limit) counts.set(file, count);
  }
  return counts;
}

function readBaseline(path) {
  const contents = JSON.parse(readFileSync(path, "utf8"));
  if (!contents || typeof contents !== "object" || Array.isArray(contents)) {
    throw new Error(`${path}: expected an object mapping source files to line counts.`);
  }
  const entries = Object.entries(contents);
  for (const [file, count] of entries) {
    const limit = standardLimit(file);
    if (
      !file.startsWith("src/") ||
      limit === undefined ||
      !Number.isSafeInteger(count) ||
      count <= limit
    ) {
      throw new Error(`${path}: invalid baseline entry for ${file}.`);
    }
  }
  return new Map(entries);
}

function run(root, update, baseRoot) {
  const path = join(root, baselineFile);
  const baseline = readBaseline(path);
  const counts = oversizedFiles(root);

  if (update) {
    const reduced = new Map();
    for (const [file, count] of counts) {
      if (baseline.has(file)) reduced.set(file, Math.min(count, baseline.get(file)));
    }
    writeFileSync(path, `${JSON.stringify(Object.fromEntries(reduced), null, 2)}\n`);
    return;
  }

  const guidance = "Put the new code in its own module (AGENTS.md rule 4).";
  if (baseRoot) {
    const basePath = join(baseRoot, baselineFile);
    // The first pull request has no baseline on its base commit.
    const base = existsSync(basePath) ? readBaseline(basePath) : oversizedFiles(baseRoot);
    for (const [file, count] of baseline) {
      const limit = base.get(file) ?? standardLimit(file);
      if (count <= limit) continue;
      console.error(
        `${file}: baseline entry is ${count} lines, base limit is ${limit}. ${guidance}`,
      );
      process.exitCode = 1;
    }
  }
  for (const [file, count] of counts) {
    const limit = baseline.get(file) ?? standardLimit(file);
    if (count <= limit) continue;
    console.error(`${file}: ${count} counted lines, limit ${limit}. ${guidance}`);
    process.exitCode = 1;
  }
}

try {
  run(process.cwd(), process.argv.includes("--update"), process.env.FILE_LENGTH_BASE_DIR);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
