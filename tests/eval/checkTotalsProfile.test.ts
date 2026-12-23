import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type CheckTotalsReport,
  countTotals,
  FILES_PER_LANG,
  renderCheckTotalsMarkdown,
  type TotalResult,
} from "../../eval/ownAiLive/checkTotals";

const REPO_ROOT = resolve(__dirname, "../..");
let temp = "";

beforeEach(async () => {
  temp = await mkdtemp(join(tmpdir(), "im-ct-"));
});
afterEach(async () => {
  await rm(temp, { recursive: true, force: true, maxRetries: 5 });
});

async function dryRun(program: string): Promise<CheckTotalsReport> {
  const home = join(temp, "home");
  await mkdir(home);
  const failure: unknown = await promisify(execFile)(
    process.execPath,
    [
      "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
      "--import",
      "./eval/ownAiLive/tsLoader.mjs",
      "eval/ownAiLive/profile.ts",
      ...["--program", program, "--shapes", "check-totals", "--langs", "en,zh", "--dry-run"],
      ...["--data-dir", join(temp, "data"), "--out", join(temp, "report.md")],
    ],
    {
      cwd: REPO_ROOT,
      timeout: 170_000,
      maxBuffer: 10 * 1024 * 1024,
      env: { ...process.env, HOME: home, USERPROFILE: home },
    },
  ).then(
    () => null,
    (error: unknown) => error,
  );
  // A run with errors exits 1 and still writes its report, which says what they were.
  const report = await readFile(join(temp, "report.json"), "utf8").catch((error: unknown) => {
    throw failure ?? error;
  });
  return JSON.parse(report) as CheckTotalsReport;
}

const one = (more: Partial<TotalResult>): TotalResult => ({
  kind: "wrong",
  caption: "Units sold.",
  total: "3,435",
  marked: true,
  asked: true,
  calledWrong: true,
  ...more,
});

describe("check-totals", () => {
  it.each([
    ["the app runs its Check", "claude-code"],
    ["it checks a file in its own app", "antigravity"],
  ])(
    "asks about each doubtful total in both languages where %s",
    async (_, program) => {
      const { runs } = await dryRun(program);
      expect(runs.map((run) => run.errors)).toEqual(Array(2 * FILES_PER_LANG).fill([]));
      for (const lang of ["en", "zh"]) {
        const totals = runs.filter((run) => run.lang === lang).flatMap((run) => run.totals);
        expect(countTotals(totals)).toEqual({
          wrong: 22,
          caught: 22,
          right: 31,
          rightAsked: 22,
          calledWrong: 0,
        });
      }
    },
    180_000,
  );

  it("names a total called wrong that isn't, and a wrong one it missed", () => {
    const totals = [
      one({}),
      one({ caption: "Hours worked.", total: "206", calledWrong: false }),
      one({ kind: "other", caption: "Customers by channel.", total: "1,310" }),
      one({ kind: "quiet", caption: "Parcels sent.", asked: false, calledWrong: false }),
    ];
    expect(countTotals(totals)).toMatchObject({ wrong: 2, caught: 1, right: 2, calledWrong: 1 });
    const markdown = renderCheckTotalsMarkdown({
      program: "codex",
      title: "Codex CLI",
      host: "source",
      dryRun: true,
      repeats: 1,
      langs: ["en"],
      startedAt: "2026-12-22T00:00:00.000Z",
      finishedAt: "2026-12-22T00:01:00.000Z",
      runs: [
        {
          repeat: 1,
          lang: "en",
          file: 1,
          wallSec: 1,
          aiRequests: 1,
          tokensIn: null,
          tokensOut: null,
          totals,
          errors: [],
        },
      ],
    });
    expect(markdown).toContain("| en | 1 of 2 | 1 of 2 | 1 |");
    expect(markdown).toMatch(/Called wrong, and aren't\n\n- .*Customers by channel\. \(1,310\)/u);
    expect(markdown).toMatch(/Wrong, and not caught\n\n- .*Hours worked\. \(206\)/u);
  });
});
