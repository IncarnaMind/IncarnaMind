import { readdirSync, readFileSync } from "node:fs";
import { createRequire, isBuiltin } from "node:module";
import { extname, join, relative, resolve } from "node:path";
import { parseAst, transformWithEsbuild } from "vite";
import { describe, expect, test } from "vitest";

const ROOT = resolve(__dirname, "../..");
const MAIN_DIRS = ["src/core", "src/main", "src/shared"];
const SOURCE_EXTS = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".mjs", ".cjs"]);

function walkFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full));
    else if (SOURCE_EXTS.has(extname(entry.name))) out.push(full);
  }
  return out;
}

function isBarePackage(spec: string): boolean {
  return !spec.startsWith(".") && !spec.startsWith("/") && spec !== "electron" && !isBuiltin(spec);
}

function stringLiteral(node: unknown): string | null {
  if (!node || typeof node !== "object") return null;
  const typed = node as {
    type?: string;
    value?: unknown;
    quasis?: { value?: { cooked?: string } }[];
  };
  if (typed.type === "Literal" && typeof typed.value === "string") return typed.value;
  if (
    typed.type === "TemplateLiteral" &&
    Array.isArray(typed.quasis) &&
    typed.quasis.length === 1 &&
    typeof typed.quasis[0]?.value?.cooked === "string"
  ) {
    return typed.quasis[0].value.cooked;
  }
  return null;
}

async function runtimeBareSpecifiers(filePath: string): Promise<string[]> {
  const source = readFileSync(filePath, "utf8");
  const { code } = await transformWithEsbuild(source, filePath);
  const ast = parseAst(code);
  const found: string[] = [];

  const visit = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    const obj = node as Record<string, unknown>;
    if (
      (obj.type === "ImportDeclaration" ||
        obj.type === "ExportNamedDeclaration" ||
        obj.type === "ExportAllDeclaration") &&
      obj.source
    ) {
      const spec = stringLiteral(obj.source);
      if (spec && isBarePackage(spec)) found.push(spec);
    } else if (obj.type === "ImportExpression") {
      const spec = stringLiteral(obj.source);
      if (spec && isBarePackage(spec)) found.push(spec);
    } else if (obj.type === "CallExpression") {
      const callee = obj.callee as { type?: string; name?: string } | undefined;
      const args = obj.arguments as unknown[] | undefined;
      if (callee?.type === "Identifier" && callee.name === "require" && args && args.length >= 1) {
        const spec = stringLiteral(args[0]);
        if (spec && isBarePackage(spec)) found.push(spec);
      }
    }
    for (const value of Object.values(obj)) {
      if (value && typeof value === "object") visit(value);
    }
  };

  visit(ast);
  return found;
}

describe("CommonJS resolution of external main-bundle imports", () => {
  // protects=every runtime bare package import in src/core, src/main and src/shared resolves under CommonJS require (as electron-vite's main bundle does); fails_when=a module imports an ESM-only subpath like linkedom/worker that throws ERR_PACKAGE_PATH_NOT_EXPORTED in the built app
  test("every bare runtime import in src/core, src/main and src/shared resolves with CommonJS require.resolve", async () => {
    const requireFromRoot = createRequire(join(ROOT, "package.json"));
    const bySpecifier = new Map<string, string[]>();
    for (const dir of MAIN_DIRS) {
      for (const file of walkFiles(join(ROOT, dir))) {
        for (const spec of await runtimeBareSpecifiers(file)) {
          const list = bySpecifier.get(spec) ?? [];
          list.push(relative(ROOT, file));
          bySpecifier.set(spec, list);
        }
      }
    }

    expect(bySpecifier.size).toBeGreaterThan(0);

    const broken: { specifier: string; code: string; files: string[] }[] = [];
    for (const [specifier, files] of [...bySpecifier.entries()].sort()) {
      try {
        requireFromRoot.resolve(specifier);
      } catch (error) {
        const code =
          error && typeof error === "object" && "code" in error
            ? String((error as { code: unknown }).code)
            : String(error);
        broken.push({ specifier, code, files });
      }
    }

    expect(broken).toEqual([]);
  });
});
