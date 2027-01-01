import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { loadRegisteredShapes, loadStandardCases } from "../../eval/ownAiLive/shapeRegistry";
import { buildWorkbookCheckFixture } from "../../eval/ownAiLive/workbookCheckFixtures";

const ROOT = process.cwd();

function runProfile(args: string[]): { stdout: string; status: number } {
  try {
    const stdout = execFileSync(
      process.execPath,
      [
        "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
        "--import",
        "./eval/ownAiLive/tsLoader.mjs",
        "eval/ownAiLive/profile.ts",
        ...args,
      ],
      { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    return { stdout, status: 0 };
  } catch (err) {
    const e = err as { status?: number; stdout?: string; stderr?: string };
    return { stdout: `${e.stdout ?? ""}${e.stderr ?? ""}`, status: e.status ?? 1 };
  }
}

describe("live-profile self-registering shapes (#4321)", () => {
  it("discovers all built-in shapes from eval/ownAiLive/shapes/*.ts in deterministic order", async () => {
    const shapes = await loadRegisteredShapes();
    expect(shapes.map((each) => each.name)).toEqual([
      "question",
      "summary",
      "check",
      "scoped",
      "check-one",
      "check-large",
      "check-long",
      "check-conflict",
      "check-disagree-rank",
      "check-references",
      "workbook-check",
      "check-scanned",
      "check-totals",
      "meeting-templates",
      "long-meeting-notes",
      "meeting-tasks",
      "update-citation",
      "cross-lang",
      "everyday",
      "largelibrary",
    ]);
    expect(shapes.filter((each) => each.defaultIncluded).map((each) => each.name)).toEqual([
      "question",
      "summary",
      "check",
    ]);
    const standard = await loadStandardCases();
    expect(standard).toHaveLength(6);
  });

  it("keeps profile.ts, fixtures.ts and the dry-run fake free of per-shape branches and lists", () => {
    const perShapeNames =
      /"(?:question|summary|check|scoped|check-one|check-large|check-conflict|check-disagree-rank|check-references|check-totals|workbook-check|check-scanned|meeting-templates|long-meeting-notes|meeting-tasks|update-citation|cross-lang|everyday|largelibrary|largeLibrary)"/;
    for (const rel of [
      "eval/ownAiLive/profile.ts",
      "eval/ownAiLive/fixtures.ts",
      "eval/ownAiLive/dryRunFake.mjs",
      "eval/ownAiLive/dryRunShapes.mjs",
    ]) {
      const source = readFileSync(join(ROOT, rel), "utf8");
      expect(source, `${rel} should hold no per-shape literal names`).not.toMatch(perShapeNames);
    }
  });

  it("renders --shapes dynamically in --help and enforces shape-declared requirements", () => {
    const help = runProfile(["--help"]);
    expect(help.status).toBe(0);
    expect(help.stdout).toContain(
      "question,summary,check,scoped,check-one,check-large,check-long,check-conflict,check-disagree-rank,check-references,workbook-check,check-scanned,check-totals,meeting-templates,long-meeting-notes,meeting-tasks,update-citation,cross-lang,everyday,largelibrary",
    );
    expect(help.stdout).toContain("(default: question,summary,check)");
    expect(help.stdout).toContain("--cols <n>");
    expect(help.stdout).toContain("--docs-dir <dir>");
    expect(help.stdout).toContain("--docs-folder-name <name>");
    expect(help.stdout).toContain("--replies <file>");
    expect(help.stdout).toContain("--check-after");

    const bad = runProfile(["--program", "antigravity", "--shapes", "check", "--dry-run"]);
    expect(bad.status).not.toBe(0);
    expect(bad.stdout).toContain("--shapes check requires summary");
  }, 120_000);

  it("merges two branches that each add a new shape without conflict and loads both", async () => {
    const work = mkdtempSync(join(tmpdir(), "im-4321-merge-"));
    try {
      const git = (...args: string[]) =>
        execFileSync("git", args, {
          cwd: work,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
        });
      git("init", "-b", "main");
      git("config", "user.name", "Test");
      git("config", "user.email", "test@example.com");
      writeFileSync(join(work, "package.json"), '{"type":"module"}\n', "utf8");
      writeFileSync(
        join(work, "alpha.ts"),
        'export const shape = { name: "alpha", order: 1 };\n',
        "utf8",
      );
      git("add", ".");
      git("commit", "-m", "base");

      git("checkout", "-b", "branch-shape-one");
      writeFileSync(
        join(work, "shapeOne.ts"),
        'export const shape = { name: "shape-one", order: 10, dryRun: { matchNote: () => false } };\n',
        "utf8",
      );
      git("add", ".");
      git("commit", "-m", "add shape-one");

      git("checkout", "main");
      git("checkout", "-b", "branch-shape-two");
      writeFileSync(
        join(work, "shapeTwo.ts"),
        'export const shape = { name: "shape-two", order: 20, dryRun: { matchNote: () => false } };\n',
        "utf8",
      );
      git("add", ".");
      git("commit", "-m", "add shape-two");

      git("merge", "--no-edit", "branch-shape-one");

      const loaded = await loadRegisteredShapes(work);
      expect(loaded.map((each) => each.name)).toEqual(["alpha", "shape-one", "shape-two"]);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  it("loads a shape that imports ../fixtures without its extension in the profile and in the dry-run child", () => {
    const work = mkdtempSync(join(tmpdir(), "im-4321-ext-"));
    try {
      mkdirSync(join(work, "shapes"));
      writeFileSync(
        join(work, "fixtures.ts"),
        'export const PROBE_NAME: string = "probe";\n',
        "utf8",
      );
      writeFileSync(
        join(work, "shapes", "probe.ts"),
        'import { PROBE_NAME } from "../fixtures";\n\nexport const shape = { name: PROBE_NAME, dryRun: { matchNote: () => false } };\n',
        "utf8",
      );
      const names = (nodeArgs: string[], module: string, call: string) =>
        execFileSync(
          process.execPath,
          [
            ...nodeArgs,
            "--input-type=module",
            "-e",
            `const m = await import(${JSON.stringify(pathToFileURL(join(ROOT, module)).href)});
console.log((await m.${call}(process.argv[1])).map((each) => each.name).join());`,
            join(work, "shapes"),
          ],
          { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
        ).trim();

      const profileArgs = ["--import", "./eval/ownAiLive/tsLoader.mjs"];
      expect(names(profileArgs, "eval/ownAiLive/shapeRegistry.ts", "loadRegisteredShapes")).toBe(
        "probe",
      );
      // The profile starts the fake with plain node, so no loader flag here.
      expect(names([], "eval/ownAiLive/dryRunShapes.mjs", "loadDryRunHandlers")).toBe("probe");
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }, 60_000);

  it("runs question,summary,check and scoped dry-run profiles cleanly via registered shapes", () => {
    const work = mkdtempSync(join(tmpdir(), "im-4321-dry-"));
    try {
      const qscOut = join(work, "qsc.md");
      const qsc = runProfile([
        "--program",
        "antigravity",
        "--shapes",
        "question,summary,check",
        "--dry-run",
        "--data-dir",
        join(work, "d1"),
        "--out",
        qscOut,
      ]);
      expect(qsc.status, qsc.stdout).toBe(0);
      const qscJson = JSON.parse(readFileSync(join(work, "qsc.json"), "utf8")) as {
        profiles: Array<{ mode: string; lang: string; shape: string; errors: string[] }>;
      };
      expect(qscJson.profiles).toHaveLength(12);
      expect(qscJson.profiles.every((p) => p.errors.length === 0)).toBe(true);

      const scopedOut = join(work, "scoped.md");
      const scoped = runProfile([
        "--program",
        "antigravity",
        "--shapes",
        "scoped",
        "--dry-run",
        "--data-dir",
        join(work, "d2"),
        "--out",
        scopedOut,
      ]);
      expect(scoped.status, scoped.stdout).toBe(0);
      const scopedJson = JSON.parse(readFileSync(join(work, "scoped.json"), "utf8")) as {
        profiles: Array<{
          mode: string;
          lang: string;
          shape: string;
          errors: string[];
          scopeReport?: { inScopeOnly: boolean };
        }>;
      };
      expect(scopedJson.profiles).toHaveLength(10);
      expect(scopedJson.profiles.every((p) => p.errors.length === 0)).toBe(true);
      expect(scopedJson.profiles.every((p) => p.scopeReport?.inScopeOnly === true)).toBe(true);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }, 180_000);

  it("supports --cols 30 on workbook-check with truth and correction pairs while keeping --cols 4 byte-identical", () => {
    for (const lang of ["en", "zh"] as const) {
      const def = buildWorkbookCheckFixture(100, lang);
      const explicit4 = buildWorkbookCheckFixture(100, lang, 4);
      expect(Buffer.compare(def.workbookBytes, explicit4.workbookBytes)).toBe(0);
      expect(explicit4.documents).toEqual(def.documents);
      expect(explicit4.cells).toEqual(def.cells);
      expect(explicit4.folderName).toBe(def.folderName);
      expect(explicit4.workbookFilename).toBe(def.workbookFilename);

      const wide = buildWorkbookCheckFixture(100, lang, 30);
      expect(wide.cols).toBe(30);
      expect(wide.cells).toHaveLength(150);
      expect(wide.cells.some((c) => c.isCorrection)).toBe(true);
      expect(wide.cells.some((c) => c.faultKind === "supported")).toBe(true);
      expect(wide.cells.some((c) => c.faultKind === "neighbour-row")).toBe(true);
      expect(wide.cells.some((c) => c.faultKind === "wrong-unit")).toBe(true);
      expect(wide.cells.some((c) => c.faultKind === "not-in-docs")).toBe(true);
      expect(wide.documents.length).toBeGreaterThanOrEqual(2);
    }

    const work = mkdtempSync(join(tmpdir(), "im-4372-cols30-"));
    try {
      const wbOut = join(work, "wb-cols30.md");
      const res = runProfile([
        "--program",
        "claude-code",
        "--shapes",
        "workbook-check",
        "--cells",
        "100",
        "--cols",
        "30",
        "--cap",
        "10",
        "--langs",
        "en,zh",
        "--dry-run",
        "--data-dir",
        join(work, "data"),
        "--out",
        wbOut,
      ]);
      expect(res.status, res.stdout).toBe(0);
      const json = JSON.parse(readFileSync(join(work, "wb-cols30.json"), "utf8")) as {
        cols: number;
        runs: Array<{
          cols: number;
          lang: string;
          endStatus: string;
          totalCells: number;
          rightTotal: number;
          wrongTotal: number;
          neverReported: number;
          boundBytes: number;
          errors: string[];
          trace: {
            maxCellsOnPage: number;
            largestPageBytes: number;
            splitRows: string[];
            truthPassagesHeld: number;
            truthPassagesTotal: number;
          };
        }>;
      };
      expect(json.cols).toBe(30);
      expect(json.runs).toHaveLength(2);
      for (const run of json.runs) {
        expect(run.cols, run.lang).toBe(30);
        expect(run.endStatus, run.lang).toBe("ended");
        expect(run.errors, run.lang).toEqual([]);
        expect(run.totalCells, run.lang).toBe(150);
        expect(run.wrongTotal, run.lang).toBe(0);
        expect(run.neverReported, run.lang).toBe(0);
        expect(run.rightTotal, run.lang).toBe(150);
        expect(run.trace.splitRows, run.lang).toEqual([]);
        expect(run.trace.maxCellsOnPage, run.lang).toBe(30);
        expect(run.trace.largestPageBytes, run.lang).toBeLessThanOrEqual(run.boundBytes);
        expect(run.trace.truthPassagesHeld, run.lang).toBe(run.trace.truthPassagesTotal);
      }
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }, 120_000);

  it("gets every workbook cell right on a program that reads the conversation's own files", () => {
    const work = mkdtempSync(join(tmpdir(), "im-4392-workbook-"));
    try {
      const res = runProfile([
        ...["--program", "antigravity", "--shapes", "workbook-check", "--cells", "100"],
        ...["--langs", "en,zh", "--dry-run", "--data-dir", join(work, "data")],
        ...["--out", join(work, "workbook.md")],
      ]);
      expect(res.status, res.stdout).toBe(0);
      const { runs } = JSON.parse(readFileSync(join(work, "workbook.json"), "utf8")) as {
        runs: { lang: string; rightTotal: number; wrongTotal: number; neverReported: number }[];
      };
      expect(runs).toHaveLength(2);
      for (const run of runs) {
        expect(run, run.lang).toMatchObject({ rightTotal: 100, wrongTotal: 0, neverReported: 0 });
      }
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }, 120_000);
});
