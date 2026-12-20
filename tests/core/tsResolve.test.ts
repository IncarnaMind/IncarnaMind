import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

function runWithLoader(code: string): string {
  return execFileSync(
    process.execPath,
    [
      "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
      "--import",
      "./scripts/tsResolve.mjs",
      "--input-type=module",
      "-e",
      code,
    ],
    { cwd: ROOT, encoding: "utf8" },
  );
}

describe("scripts/tsResolve.mjs", () => {
  test("resolves and loads name.ts when both name.ts and a sibling folder name/ exist", () => {
    const resolved = runWithLoader('console.log(import.meta.resolve("./src/core/agents/access"));');
    expect(resolved.trim().split(/\r?\n/).at(-1)).toMatch(/\/src\/core\/agents\/access\.ts$/);

    const loaded = runWithLoader(
      'const mod = await import("./src/core/storage/migrations"); console.log(Array.isArray(mod.migrations));',
    );
    expect(loaded.trim().split(/\r?\n/).at(-1)).toBe("true");
  });

  test("rethrows the original ERR_UNSUPPORTED_DIR_IMPORT when no sibling .ts file exists", () => {
    let caught: unknown;
    try {
      runWithLoader('await import("./src/core/agents");');
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeDefined();
    expect(String((caught as { stderr?: string }).stderr ?? caught)).toContain(
      "ERR_UNSUPPORTED_DIR_IMPORT",
    );
  });
});
