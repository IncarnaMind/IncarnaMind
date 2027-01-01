import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { EverydayReport } from "../../eval/ownAiLive/everyday";
import { CONVERSATION_FILES_OMITTED_TOOLS } from "../../src/core/agents/conversationFilesPrompt";
import { buildPdf } from "../helpers/pdf";

const ROOT = process.cwd();

function runProfile(
  args: string[],
  tempHome: string,
  tempTmp: string,
  extraEnv?: Record<string, string>,
): { stdout: string; status: number } {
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
      {
        cwd: ROOT,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, HOME: tempHome, TMPDIR: tempTmp, ...extraEnv },
        timeout: 180_000,
      },
    );
    return { stdout, status: 0 };
  } catch (err) {
    const e = err as { status?: number; stdout?: string; stderr?: string };
    return { stdout: `${e.stdout ?? ""}${e.stderr ?? ""}`, status: e.status ?? 1 };
  }
}

function makeScratch(prefix: string): {
  root: string;
  home: string;
  tmp: string;
  data: string;
} {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const home = join(root, "home");
  const tmp = join(root, "tmp");
  const data = join(root, "data");
  mkdirSync(home, { recursive: true });
  mkdirSync(tmp, { recursive: true });
  mkdirSync(data, { recursive: true });
  return { root, home, tmp, data };
}

function runNativeProfile(
  program: string,
  scratch: ReturnType<typeof makeScratch>,
  langs = "en",
  extraArgs: string[] = [],
  extraEnv?: Record<string, string>,
) {
  return runProfile(
    [
      "--program",
      program,
      "--shapes",
      "everyday",
      "--langs",
      langs,
      "--dry-run",
      "--data-dir",
      scratch.data,
      "--out",
      join(scratch.root, "out.md"),
      ...extraArgs,
    ],
    scratch.home,
    scratch.tmp,
    extraEnv,
  );
}

describe("everyday live-profile set and CLI options (#4392)", () => {
  it("fails the standalone edit score when another file is created", () => {
    const scratch = makeScratch("im-everyday-extra-");
    try {
      const res = runNativeProfile("claude-code", scratch, "en", [], {
        EVAL_EVERYDAY_FAULT: "edit-extra-file",
      });
      expect(res.status, res.stdout).toBe(0);
      const report = JSON.parse(
        readFileSync(join(scratch.root, "out.json"), "utf8"),
      ) as EverydayReport;
      const edit = report.results.find((row) => row.arm === "standalone" && row.kind === "edit");
      expect(edit?.editScore?.passed).toBe(false);
      expect(edit?.editScore?.otherFilesUnchanged).toBe(false);
    } finally {
      rmSync(scratch.root, { recursive: true, force: true });
    }
  }, 180_000);
  it.each(["claude-code", "codex"])(
    "rejects an unavailable %s model",
    (program) => {
      const scratch = makeScratch("im-everyday-model-");
      try {
        const res = runNativeProfile(program, scratch, "en", ["--model", "not-a-real-model"]);
        expect(res.status).not.toBe(0);
        expect(res.stdout).toContain("not available in the app");
      } finally {
        rmSync(scratch.root, { recursive: true, force: true });
      }
    },
    180_000,
  );
  it.each(["claude-code", "codex"])(
    "compares %s with the program alone",
    (program) => {
      const scratch = makeScratch("im-everyday-native-");
      try {
        const res = runNativeProfile(program, scratch, "en,zh", [], {
          EVAL_EXPECT_STANDALONE_MODEL: program === "codex" ? "dry-model" : "claude-sonnet-5-5",
        });
        expect(res.status, res.stdout).toBe(0);
        const report = JSON.parse(
          readFileSync(join(scratch.root, "out.json"), "utf8"),
        ) as EverydayReport;
        expect(report.standaloneSupported).toBe(true);
        expect(report.results).toHaveLength(12);
        for (const row of report.results) {
          expect(row.errors, `${row.arm}/${row.kind}`).toEqual([]);
          if (row.arm === "standalone") {
            expect(row.permissionAsks?.length).toBeGreaterThan(0);
            expect(row.permissionAsks?.every((ask) => ask.answer === "allow_once")).toBe(true);
            expect(row.profile.stretches.some((stretch) => stretch.kind === "ask")).toBe(true);
          }
          expect(row.firstWordsMs).not.toBeNull();
          expect(row.reply).not.toBe("");
          if (row.kind === "question") expect(row.questionScore?.passed).toBe(true);
          if (row.kind === "summary") expect(row.summaryScore?.passed).toBe(true);
          if (row.kind === "edit") expect(row.editScore?.passed).toBe(true);
        }
      } finally {
        rmSync(scratch.root, { recursive: true, force: true });
      }
    },
    180_000,
  );

  it.each([false, true])(
    "runs all three everyday requests in both arms and both languages (conversationFiles=%s)",
    (conversationFiles) => {
      const scratch = makeScratch("im-everyday-pass-");
      const outMd = join(scratch.root, "everyday.md");
      const outJson = join(scratch.root, "everyday.json");
      const repliesPath = join(scratch.root, "replies.jsonl");
      try {
        const res = runProfile(
          [
            "--program",
            "antigravity",
            "--shapes",
            "everyday",
            "--langs",
            "en,zh",
            ...(conversationFiles ? ["--conversation-files"] : []),
            "--replies",
            repliesPath,
            "--dry-run",
            "--data-dir",
            scratch.data,
            "--out",
            outMd,
          ],
          scratch.home,
          scratch.tmp,
        );
        expect(res.status, res.stdout).toBe(0);

        const report = JSON.parse(readFileSync(outJson, "utf8")) as EverydayReport;
        const markdown = readFileSync(outMd, "utf8");
        expect(report.dryRun).toBe(true);
        expect(report.conversationFiles).toBe(true);
        expect(report.standaloneSupported).toBe(true);
        // 2 languages x 2 arms x 3 requests = 12 rows.
        expect(report.results).toHaveLength(12);

        for (const row of report.results) {
          expect(row.errors, `${row.arm}/${row.lang}/${row.kind}`).toEqual([]);
          if (row.kind === "question") {
            expect(row.questionScore?.figureExact, `${row.arm}/${row.lang}`).toBe(true);
            expect(row.questionScore?.pageMatches, `${row.arm}/${row.lang}`).toBe(true);
            expect(row.questionScore?.namedPages, `${row.arm}/${row.lang}`).toEqual([187]);
            expect(row.questionScore?.openedDocuments.length, `${row.arm}/${row.lang}`).toBe(1);
            expect(row.questionScore?.passed, `${row.arm}/${row.lang}`).toBe(true);
          } else if (row.kind === "summary") {
            expect(row.summaryScore?.factsMatched, `${row.arm}/${row.lang}`).toBe(12);
            expect(row.summaryScore?.factsTotal, `${row.arm}/${row.lang}`).toBe(12);
            expect(row.summaryScore?.openedCount, `${row.arm}/${row.lang}`).toBe(12);
            expect(row.summaryScore?.passed, `${row.arm}/${row.lang}`).toBe(true);
          } else if (row.kind === "edit") {
            expect(row.editScore?.onlyThirdChanged, `${row.arm}/${row.lang}`).toBe(true);
            expect(row.editScore?.isShorter, `${row.arm}/${row.lang}`).toBe(true);
            expect(row.editScore?.allNumbersKept, `${row.arm}/${row.lang}`).toBe(true);
            expect(row.editScore?.passed, `${row.arm}/${row.lang}`).toBe(true);
          }
          if (row.arm === "note") {
            for (const withheld of CONVERSATION_FILES_OMITTED_TOOLS) {
              expect(
                row.ourToolsByName[withheld],
                `${row.lang}/${row.kind} called withheld tool ${withheld}`,
              ).toBeUndefined();
            }
          }
        }

        // Report Markdown carries summary table with every score and standard timing columns.
        expect(markdown).toContain("## Summary");
        expect(markdown).toContain("First words (s)");
        expect(markdown).toContain("On screen (s)");
        expect(markdown).toContain("Model turns");
        expect(markdown).toContain("Our Tools");
        expect(markdown).toContain("fig:yes · page:187 (yes)");
        expect(markdown).toContain("facts:12/12 · opened:12/12");
        expect(markdown).toContain("only3rd:yes");

        // --replies appended one JSON line per request with reply and post-turn Note text.
        const replyLines = readFileSync(repliesPath, "utf8")
          .trim()
          .split("\n")
          .map(
            (line) =>
              JSON.parse(line) as {
                mode: string;
                shape: string;
                reply: string;
                noteText: string | null;
              },
          );
        expect(replyLines).toHaveLength(12);
        const noteEdit = replyLines.find((r) => r.mode === "note" && r.shape === "everyday-edit");
        const aloneEdit = replyLines.find(
          (r) => r.mode === "standalone" && r.shape === "everyday-edit",
        );
        expect(noteEdit?.reply.length).toBeGreaterThan(0);
        expect(noteEdit?.noteText).toContain("18.4");
        expect(aloneEdit?.noteText).toContain("18.4");
      } finally {
        rmSync(scratch.root, { recursive: true, force: true });
      }
    },
    180_000,
  );

  it("produces failing cases for every everyday score under EVAL_EVERYDAY_FAULT=fail-all", () => {
    const scratch = makeScratch("im-everyday-fail-");
    const outMd = join(scratch.root, "everyday-fail.md");
    const outJson = join(scratch.root, "everyday-fail.json");
    try {
      const res = runProfile(
        [
          "--program",
          "antigravity",
          "--shapes",
          "everyday",
          "--langs",
          "en",
          "--conversation-files",
          "--dry-run",
          "--data-dir",
          scratch.data,
          "--out",
          outMd,
        ],
        scratch.home,
        scratch.tmp,
        { EVAL_EVERYDAY_FAULT: "fail-all" },
      );
      expect(res.status, res.stdout).toBe(0);
      const report = JSON.parse(readFileSync(outJson, "utf8")) as EverydayReport;
      expect(report.results).toHaveLength(6);

      for (const arm of ["note", "standalone"] as const) {
        const q = report.results.find((r) => r.arm === arm && r.kind === "question")?.questionScore;
        expect(q?.figureExact, arm).toBe(false);
        expect(q?.pageMatches, arm).toBe(false);
        expect(q?.openedDocuments, arm).toEqual([]);
        expect(q?.passed, arm).toBe(false);

        const s = report.results.find((r) => r.arm === arm && r.kind === "summary")?.summaryScore;
        expect(s?.factsMatched, arm).toBe(4);
        expect(s?.openedCount, arm).toBe(4);
        expect(s?.passed, arm).toBe(false);

        const e = report.results.find((r) => r.arm === arm && r.kind === "edit")?.editScore;
        expect(e?.onlyThirdChanged, arm).toBe(false);
        expect(e?.isShorter, arm).toBe(false);
        expect(e?.allNumbersKept, arm).toBe(false);
        expect(e?.missingNumbers, arm).toContain("320");
        expect(e?.passed, arm).toBe(false);
      }
    } finally {
      rmSync(scratch.root, { recursive: true, force: true });
    }
  }, 180_000);

  it.each(["summary-error", "summary-rpc-error"] as const)(
    "marks program errors as failed without times or answers in both arms (EVAL_EVERYDAY_FAULT=%s)",
    (fault) => {
      const scratch = makeScratch(`im-everyday-${fault}-`);
      const outMd = join(scratch.root, `everyday-${fault}.md`);
      const outJson = join(scratch.root, `everyday-${fault}.json`);
      try {
        const res = runProfile(
          [
            "--program",
            "antigravity",
            "--shapes",
            "everyday",
            "--langs",
            "en",
            "--conversation-files",
            "--dry-run",
            "--data-dir",
            scratch.data,
            "--out",
            outMd,
          ],
          scratch.home,
          scratch.tmp,
          { EVAL_EVERYDAY_FAULT: fault },
        );
        expect(res.status, res.stdout).toBe(1);

        const report = JSON.parse(readFileSync(outJson, "utf8")) as EverydayReport;
        const markdown = readFileSync(outMd, "utf8");
        expect(report.results).toHaveLength(6);

        for (const arm of ["note", "standalone"] as const) {
          const q = report.results.find((r) => r.arm === arm && r.kind === "question");
          expect(q?.failed, `${arm} question`).toBe(false);
          expect(q?.questionScore?.passed, `${arm} question`).toBe(true);
          expect(q?.totalMs, `${arm} question`).not.toBeNull();

          const s = report.results.find((r) => r.arm === arm && r.kind === "summary");
          expect(s?.failed, `${arm} summary`).toBe(true);
          expect(s?.summaryScore, `${arm} summary`).toBeUndefined();
          expect(s?.firstWordsMs, `${arm} summary`).toBeNull();
          expect(s?.onScreenMs, `${arm} summary`).toBeNull();
          expect(s?.totalMs, `${arm} summary`).toBeNull();
          expect(s?.errors.join("; "), `${arm} summary`).toContain(
            "the file or media data is empty, corrupted, or malformed",
          );

          const e = report.results.find((r) => r.arm === arm && r.kind === "edit");
          expect(e?.failed, `${arm} edit`).toBe(false);
          expect(e?.editScore?.passed, `${arm} edit`).toBe(true);
          expect(e?.totalMs, `${arm} edit`).not.toBeNull();
        }

        expect(markdown).toContain(
          "| R1 | Note | EN | 2: Summary (12-doc Folder) | failed | — | — | — |",
        );
        expect(markdown).toContain(
          "| R1 | Alone | EN | 2: Summary (12-doc Folder) | failed | — | — | — |",
        );
        expect(markdown).toContain("| R1 | Note | EN | failed | — | — |");
        expect(markdown).toContain("| R1 | Alone | EN | failed | — | — |");
        expect(markdown).not.toContain("facts:0/12");
      } finally {
        rmSync(scratch.root, { recursive: true, force: true });
      }
    },
    180_000,
  );

  it("loads arbitrary binary files via --docs-dir, names the Folder with --docs-folder-name, and appends --replies JSONL", () => {
    const scratch = makeScratch("im-docs-dir-");
    const customDocs = join(scratch.root, "custom-docs");
    mkdirSync(customDocs, { recursive: true });
    // Include a real binary PDF (fails if read/written as UTF-8 text) plus a Markdown file.
    const pdfBytes = Buffer.from(
      buildPdf([
        {
          lines: [
            "Northwind Logistics Q3 2026 Custom Brief",
            "Northwind Logistics reported Q3 2026 revenue of $48.2 million and 18.4% operating margin.",
            "Total staff across the three hubs stood at 1,420 with 22% solar savings.",
          ],
        },
      ]),
    );
    writeFileSync(join(customDocs, "Custom-Q3-Report.pdf"), pdfBytes);
    writeFileSync(
      join(customDocs, "Northwind-Q3-2026-Results.md"),
      "# Custom Note\n\nNorthwind revenue reached $48.2 million with 18.4% margin and 1,420 staff.\n",
      "utf8",
    );
    const outMd = join(scratch.root, "custom.md");
    const repliesPath = join(scratch.root, "replies.jsonl");
    // Pre-seed one line so we verify --replies appends instead of truncating.
    writeFileSync(repliesPath, `${JSON.stringify({ seed: true })}\n`, "utf8");

    try {
      const res = runProfile(
        [
          "--program",
          "antigravity",
          "--shapes",
          "question,summary",
          "--langs",
          "en",
          "--docs-dir",
          customDocs,
          "--docs-folder-name",
          "Custom Field Interviews",
          "--conversation-files",
          "--keep-data",
          "--replies",
          repliesPath,
          "--dry-run",
          "--data-dir",
          scratch.data,
          "--out",
          outMd,
        ],
        scratch.home,
        scratch.tmp,
      );
      expect(res.status, res.stdout).toBe(0);

      // Verify the custom Folder name and the binary PDF both landed in the Library index.
      const findIndex = (dir: string): string[] => {
        const out: string[] = [];
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
          const full = join(dir, entry.name);
          if (entry.isDirectory()) out.push(...findIndex(full));
          else if (entry.name === "INDEX.txt") out.push(full);
        }
        return out;
      };
      const indexFiles = findIndex(scratch.data);
      expect(indexFiles.length).toBeGreaterThan(0);
      const indexContent = indexFiles.map((p) => readFileSync(p, "utf8")).join("\n");
      expect(indexContent).toContain("Folder: Custom Field Interviews");
      expect(indexContent).toContain("Custom-Q3-Report | pdf");

      const lines = readFileSync(repliesPath, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as Record<string, unknown>);
      // 1 seed + 2 Note requests (question, summary) + 2 standalone requests = 5 lines.
      expect(lines).toHaveLength(5);
      expect(lines[0]).toEqual({ seed: true });
      const noteSummary = lines.find((r) => r.mode === "note" && r.shape === "summary");
      expect(typeof noteSummary?.reply).toBe("string");
      expect(String(noteSummary?.noteText ?? "")).toContain("48.2");
      const standaloneQuestion = lines.find(
        (r) => r.mode === "standalone" && r.shape === "question",
      );
      expect(typeof standaloneQuestion?.reply).toBe("string");
      expect(standaloneQuestion?.noteText).toBeNull();
    } finally {
      rmSync(scratch.root, { recursive: true, force: true });
    }
  }, 180_000);
});
