import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readAskedCheckLanded } from "../../eval/ownAiLive/askFileCheck";
import type { CheckReferencesReport } from "../../eval/ownAiLive/checkReferences";

const REPO_ROOT = resolve(__dirname, "../..");
let temp = "";

beforeEach(async () => {
  temp = await mkdtemp(join(tmpdir(), "im-cr-"));
});
afterEach(async () => {
  await rm(temp, { recursive: true, force: true, maxRetries: 5 });
});

async function dryRun(program: string): Promise<CheckReferencesReport> {
  const home = join(temp, "home");
  await mkdir(home);
  await promisify(execFile)(
    process.execPath,
    [
      "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
      "--import",
      "./eval/ownAiLive/tsLoader.mjs",
      "eval/ownAiLive/profile.ts",
      ...["--program", program, "--shapes", "check-references", "--langs", "en,zh", "--dry-run"],
      ...["--data-dir", join(temp, "data"), "--out", join(temp, "report.md")],
    ],
    {
      cwd: REPO_ROOT,
      timeout: 120_000,
      maxBuffer: 10 * 1024 * 1024,
      env: { ...process.env, HOME: home, USERPROFILE: home },
    },
  );
  return JSON.parse(await readFile(join(temp, "report.json"), "utf8")) as CheckReferencesReport;
}

describe("check-references", () => {
  it.each(["antigravity", "claude-code"])(
    "checks every file in both languages on %s and leaves the reference lists out",
    async (program) => {
      const { runs } = await dryRun(program);
      expect(runs.map((run) => run.errors)).toEqual(Array(8).fill([]));
      for (const lang of ["en", "zh"]) {
        const of = (file: string) => runs.find((run) => run.lang === lang && run.file === file);
        expect(of("no-references")).toMatchObject({ entriesLeftOut: 0, sentencesLeftOut: 0 });
        expect(of("forty-references")).toMatchObject({ entriesLeftOut: 40, entriesJudged: 0 });
        for (const run of runs) expect(run.sentencesMarked).toBeGreaterThan(0);
      }
    },
    150_000,
  );
});

describe("readAskedCheckLanded", () => {
  const TARGET = "file:one";
  const since = "2026-01-01T00:00:00.000Z";
  const answer = (second: number, structuredContent: object) =>
    JSON.stringify({
      event: "tool.end",
      at: `2026-01-01T00:00:0${second}.000Z`,
      data: { result: { structuredContent } },
    });
  const landed = async (lines: string[]) => {
    const dir = join(temp, "request-traces", "day");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "trace.jsonl"), `${lines.join("\n")}\n`);
    return readAskedCheckLanded(temp, TARGET, since);
  };

  it("is done once a report gives the counts", async () => {
    expect(
      await landed([
        answer(1, { mindId: TARGET, task: "t1" }),
        answer(2, { mindId: TARGET, counts: { needLook: 1 } }),
      ]),
    ).toBe(true);
  });

  it("isn't done when the program stopped with sentences still handed out", async () => {
    expect(await landed([answer(1, { mindId: TARGET, task: "t1" })])).toBe(false);
  });

  it("isn't done when the last report asked for a result again", async () => {
    expect(
      await landed([
        answer(1, { mindId: TARGET, task: "t1" }),
        answer(2, { mindId: TARGET, marked: 3 }),
      ]),
    ).toBe(false);
  });

  it("doesn't take another file's Check for this one's", async () => {
    expect(await landed([answer(1, { mindId: "file:two", counts: { needLook: 1 } })])).toBe(false);
  });
});
