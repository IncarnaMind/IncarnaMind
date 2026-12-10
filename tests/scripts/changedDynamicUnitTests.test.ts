import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
  findDynamicUnitTestsForChanges,
  stripComments,
} from "../../scripts/changed-dynamic-unit-tests.mjs";

const SCRIPT = join(__dirname, "..", "..", "scripts", "changed-dynamic-unit-tests.mjs");
const tempDirs: string[] = [];

function createFixtureRepo(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "incarnamind-dyn-unit-"));
  tempDirs.push(root);
  for (const [rel, content] of Object.entries(files)) {
    const full = join(root, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content, "utf8");
  }
  return root;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("changed-dynamic-unit-tests", () => {
  test("follows variable, ternary, and template-literal dynamic imports transitively", () => {
    const root = createFixtureRepo({
      "src/leaf.ts": "export const leaf = 1;\n",
      "src/reexport.ts": 'export { leaf } from "./leaf";\n',
      "src/editor/Card.tsx":
        'import { leaf } from "../reexport";\nexport const Card = () => leaf;\n',
      "src/editor/Notice.tsx": "export const Notice = () => null;\n",
      "src/viewer/Image.tsx": "export const Image = () => null;\n",
      "src/viewer/Text.tsx": "export const Text = () => null;\n",
      "src/unrelated.ts": "export const unused = 0;\n",
      "tests/renderer/card.test.ts": [
        'import { unused } from "../../src/unrelated";',
        'const viewPath = "../../src/editor/Card";',
        "export async function load() { return [unused, await import(viewPath)]; }",
      ].join("\n"),
      "tests/renderer/notice.test.ts": [
        'const editorDir = "../../src/editor";',
        `export async function load() { return import(\`\${editorDir}/Notice.tsx\`); }`,
      ].join("\n"),
      "tests/renderer/viewer.test.ts": [
        "export async function load(kind: string) {",
        "  const viewPath =",
        '    kind === "image" ? "../../src/viewer/Image.tsx" : "../../src/viewer/Text.tsx";',
        "  return import(/* @vite-ignore */ viewPath);",
        "}",
      ].join("\n"),
      "tests/renderer/literalOnly.test.ts": [
        'export async function load() { return import("../../src/leaf"); }',
      ].join("\n"),
    });

    // Changing leaf reaches Card.tsx through reexport.ts and selects card.test.ts, not literalOnly.
    expect(findDynamicUnitTestsForChanges(["src/leaf.ts"], root)).toEqual([
      "tests/renderer/card.test.ts",
    ]);

    // Changing only the statically imported file does not re-select card.test.ts (Vitest already runs it).
    expect(findDynamicUnitTestsForChanges(["src/unrelated.ts"], root)).toEqual([]);

    // Template literal expansion selects notice.test.ts.
    expect(findDynamicUnitTestsForChanges(["src/editor/Notice.tsx"], root)).toEqual([
      "tests/renderer/notice.test.ts",
    ]);

    // Both branches of a ternary dynamic import select viewer.test.ts.
    expect(findDynamicUnitTestsForChanges(["src/viewer/Image.tsx"], root)).toEqual([
      "tests/renderer/viewer.test.ts",
    ]);
    expect(findDynamicUnitTestsForChanges(["src/viewer/Text.tsx"], root)).toEqual([
      "tests/renderer/viewer.test.ts",
    ]);
  });

  test("follows dynamic imports performed inside a shared test helper", () => {
    const root = createFixtureRepo({
      "src/widget.tsx": "export const Widget = () => null;\n",
      "tests/helpers/loadWidget.ts": [
        'const widgetPath = "../../src/widget";',
        "export const loadWidget = () => import(widgetPath);",
      ].join("\n"),
      "tests/renderer/usesHelper.test.ts": [
        'import { loadWidget } from "../helpers/loadWidget";',
        "export const run = () => loadWidget();",
      ].join("\n"),
    });

    expect(findDynamicUnitTestsForChanges(["src/widget.tsx"], root)).toEqual([
      "tests/renderer/usesHelper.test.ts",
    ]);
  });

  test("ignores commented-out dynamic imports and keeps quotes inside regexes safe", () => {
    const root = createFixtureRepo({
      "src/target.ts": "export const target = 1;\n",
      "tests/renderer/commentOnly.test.ts": [
        '// const p = "../../src/target"; await import(p);',
        '/* await import(p) "../../src/target" */',
        "export const x = 1;",
      ].join("\n"),
      "tests/renderer/afterRegex.test.ts": [
        "const quote = /'/;",
        "const url = /https?:\\/\\//;",
        'const targetPath = "../../src/target";',
        "export const load = () => [quote, url, import(targetPath)];",
      ].join("\n"),
    });

    expect(findDynamicUnitTestsForChanges(["src/target.ts"], root)).toEqual([
      "tests/renderer/afterRegex.test.ts",
    ]);
    expect(stripComments("const re = /'/;\n// comment\nconst a = 1;")).toContain("const a = 1;");
  });

  test("finds the real repository tests that Vitest --changed missed on #4310", () => {
    const forClaimPlace = findDynamicUnitTestsForChanges([
      "src/renderer/src/editor/claimCardPlace.ts",
    ]);
    expect(forClaimPlace).toContain("tests/renderer/otherCallCitation.test.ts");
    expect(forClaimPlace).toContain("tests/renderer/replyCitations.test.ts");

    expect(findDynamicUnitTestsForChanges(["src/renderer/src/editor/CheckNotReady.tsx"])).toContain(
      "tests/renderer/askedCheckEnded.test.ts",
    );
    expect(findDynamicUnitTestsForChanges(["src/renderer/src/viewer/ImageView.tsx"])).toContain(
      "tests/renderer/viewerRefusals.test.ts",
    );
  });

  test("CLI reads changed paths from stdin and prints matching unit test files", () => {
    const empty = spawnSync(process.execPath, [SCRIPT], {
      encoding: "utf8",
      input: "e2e/notes.spec.ts\n",
    });
    expect(empty.status, empty.stderr).toBe(0);
    expect(empty.stdout).toBe("");

    const matched = spawnSync(process.execPath, [SCRIPT], {
      encoding: "utf8",
      input: "src/renderer/src/editor/claimCardPlace.ts\n",
    });
    expect(matched.status, matched.stderr).toBe(0);
    const lines = matched.stdout.trim().split("\n");
    expect(lines).toContain("tests/renderer/otherCallCitation.test.ts");
    expect(lines).toContain("tests/renderer/replyCitations.test.ts");
  });
});
