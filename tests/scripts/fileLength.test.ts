import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";

const script = join(__dirname, "../../scripts/check-file-length.mjs");
const baseline = "scripts/file-length-baseline.json";
const legacy = "src/legacy.ts";
const folders: string[] = [];

function write(root: string, file: string, content: string) {
  const path = join(root, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

function tree(ceilings?: Record<string, number>) {
  const root = mkdtempSync(join(tmpdir(), "incarnamind-file-length-"));
  folders.push(root);
  mkdirSync(join(root, "src"));
  if (ceilings) write(root, baseline, `${JSON.stringify(ceilings, null, 2)}\n`);
  return root;
}

function lint(root: string, base?: string, update = false) {
  return spawnSync(process.execPath, [script, ...(update ? ["--update"] : [])], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, FILE_LENGTH_BASE_DIR: base ?? "" },
  });
}

function code(lines: number) {
  return "void 0;\n".repeat(lines);
}

afterEach(() => {
  for (const root of folders.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("counted lines", () => {
  test.each([
    { label: "blank lines", source: "\n \t \n", lines: 0 },
    { label: "line comments", source: "  // comment\nvoid 0; // trailing\n", lines: 1 },
    { label: "block comments", source: "/* one */ /* two */\nvoid 0; /* three */\n", lines: 1 },
    {
      label: "spanning block comments",
      source: "void 0; /* start\nbody\nend */ void 0;",
      lines: 2,
    },
    {
      label: "strings and CRLF",
      source: 'const url = "https://例.test/* path */";\r\n/* comment */\r\n',
      lines: 1,
    },
    {
      label: "multiline templates",
      source: "const text = `first\n// text\n/* text */\nlast`;\n",
      lines: 4,
    },
    { label: "regular expressions", source: "const pattern = /[/*]/;\nvoid 0;\n", lines: 2 },
  ])("counts $label at the TypeScript limit", ({ source, lines }) => {
    const root = tree({});
    write(root, "src/new.ts", code(300 - lines) + source);
    const fits = lint(root);
    expect(fits.status, fits.stderr).toBe(0);

    write(root, "src/new.ts", code(301 - lines) + source);
    const grows = lint(root);
    expect(grows.status, grows.stderr).toBe(1);
    expect(grows.stderr).toContain("src/new.ts: 301 counted lines, limit 300");
    expect(grows.stderr).toContain("Put the new code in its own module (AGENTS.md rule 4).");
  });

  test("counts JSX text and omits comment-only lines inside a JSX expression", () => {
    const root = tree({});
    const jsx = "const view = <div>\n// JSX text\n{/* open\ncomment\nclose */}\n</div>;\n";
    write(root, "src/new.tsx", code(395) + jsx);
    const fits = lint(root);
    expect(fits.status, fits.stderr).toBe(0);

    write(root, "src/new.tsx", code(396) + jsx);
    const result = lint(root);
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain("src/new.tsx: 401 counted lines, limit 400");
  });

  test("omits declarations, generated tables and files outside src", () => {
    const root = tree({});
    for (const path of [
      "src/types.d.ts",
      "src/core/documents/commonCharacters.ts",
      "src/core/documents/formats/htmlEntities.ts",
      "src/shared/hanVariants.ts",
      "tests/long.ts",
    ]) {
      write(root, path, code(500));
    }
    expect(lint(root).status).toBe(0);
  });
});

describe("baseline ceilings", () => {
  test.each([
    { count: 400, status: 0 },
    { count: 350, status: 0 },
    { count: 300, status: 0 },
    { count: 401, status: 1 },
  ])("checks a file with $count lines against its 400-line ceiling", ({ count, status }) => {
    const root = tree({ [legacy]: 400 });
    write(root, legacy, code(count));
    const result = lint(root);
    expect(result.status, result.stderr).toBe(status);
    if (status) expect(result.stderr).toContain(`${legacy}: ${count} counted lines, limit 400`);
    expect(JSON.parse(readFileSync(join(root, baseline), "utf8"))).toEqual({ [legacy]: 400 });
  });

  test("updates by lowering and dropping ceilings, even beside a growing or new file", () => {
    const root = tree({
      "src/below.ts": 401,
      "src/deleted.ts": 401,
      "src/grows.ts": 401,
      [legacy]: 401,
    });
    write(root, "src/below.ts", code(300));
    write(root, "src/grows.ts", code(402));
    write(root, legacy, code(350));
    write(root, "src/new.ts", code(401));

    const update = lint(root, undefined, true);
    expect(update.status, update.stderr).toBe(0);
    expect(JSON.parse(readFileSync(join(root, baseline), "utf8"))).toEqual({
      "src/grows.ts": 401,
      [legacy]: 350,
    });
    const result = lint(root);
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain("src/grows.ts: 402 counted lines, limit 401");
    expect(result.stderr).toContain("src/new.ts: 401 counted lines, limit 300");
  });

  test.each([
    { file: legacy, count: 401, limit: 400 },
    { file: "src/new.ts", count: 301, limit: 300 },
  ])(
    "rejects an edited baseline for $file even when the source fits it",
    ({ file, count, limit }) => {
      const base = tree({ [legacy]: 400 });
      const root = tree({ [legacy]: 400, [file]: count });
      write(root, file, code(count));
      expect(lint(root).status).toBe(0);

      const result = lint(root, base);
      expect(result.status, result.stderr).toBe(1);
      expect(result.stderr).toContain(
        `${file}: baseline entry is ${count} lines, base limit is ${limit}`,
      );
    },
  );

  test("accepts lower and removed ceilings compared with the base", () => {
    const base = tree({ [legacy]: 400, "src/deleted.ts": 450 });
    const root = tree({ [legacy]: 350 });
    write(root, legacy, code(350));
    const result = lint(root, base);
    expect(result.status, result.stderr).toBe(0);
  });

  test("seeds the first baseline only from the base's source files", () => {
    const base = tree();
    write(base, legacy, code(400));
    const root = tree({ [legacy]: 400 });
    write(root, legacy, code(400));
    expect(lint(root, base).status).toBe(0);

    write(root, baseline, JSON.stringify({ [legacy]: 401 }));
    const result = lint(root, base);
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain(`${legacy}: baseline entry is 401 lines, base limit is 400`);
  });
});
