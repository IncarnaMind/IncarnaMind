import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  inspectPreparedCache,
  type LargeLibraryReport,
  type PreparedLargeLibraryManifest,
} from "../../eval/ownAiLive/largeLibrary";
import {
  buildLargeLibrarySet,
  DEFAULT_LARGE_LIBRARY_SEED,
  LARGE_LIBRARY_FOLDER_COUNT,
} from "../../eval/ownAiLive/largeLibraryFixtures";
import { runProfileCli } from "../../eval/ownAiLive/profile";

const SMALL_DOCS_PER_FOLDER = 1;
const SMALL_LIBRARY_ENV = {
  EVAL_LARGE_LIBRARY_TEST_DOCS_PER_FOLDER: String(SMALL_DOCS_PER_FOLDER),
};

async function runProfile(
  args: string[],
  tempHome: string,
  extraEnv?: Record<string, string>,
): Promise<{ stdout: string; status: number }> {
  try {
    const status = await runProfileCli([...args, "--home", tempHome], {
      ...(extraEnv ? { env: extraEnv } : {}),
      quiet: true,
    });
    return { stdout: "", status };
  } catch (err) {
    return { stdout: err instanceof Error ? err.message : String(err), status: 1 };
  }
}

function makeScratch(prefix: string): {
  root: string;
  home: string;
  data: string;
} {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const home = join(root, "home");
  const data = join(root, "data");
  mkdirSync(home, { recursive: true });
  mkdirSync(data, { recursive: true });
  return { root, home, data };
}

describe("largeLibrary live-profile harness (#4392)", () => {
  it("runs all 6 requests in both arms with --conversation-files, --check-after, and prepared-folder reuse", async () => {
    const scratch = makeScratch("im-ll-profile-");
    const out1Md = join(scratch.root, "run1.md");
    const out1Json = join(scratch.root, "run1.json");
    const out2Md = join(scratch.root, "run2.md");
    const out2Json = join(scratch.root, "run2.json");

    const smallSet = buildLargeLibrarySet(DEFAULT_LARGE_LIBRARY_SEED, {
      docsPerFolder: SMALL_DOCS_PER_FOLDER,
    });
    const smallDocCount = smallSet.documents.length;
    const smallEnCount = smallSet.documents.filter((d) => d.lang === "en").length;
    const smallZhCount = smallSet.documents.filter((d) => d.lang === "zh").length;

    try {
      // Run 1: cold setup of the small test Library (same 20 Folders & both languages) + --keep-data + --check-after.
      const res1 = await runProfile(
        [
          "--program",
          "antigravity",
          "--shapes",
          "largeLibrary",
          "--conversation-files",
          "--langs",
          "en,zh",
          "--keep-data",
          "--check-after",
          "--dry-run",
          "--data-dir",
          scratch.data,
          "--out",
          out1Md,
        ],
        scratch.home,
        SMALL_LIBRARY_ENV,
      );
      expect(res1.status, res1.stdout).toBe(0);

      const report1 = JSON.parse(readFileSync(out1Json, "utf8")) as LargeLibraryReport;
      const md1 = readFileSync(out1Md, "utf8");
      expect(report1.dryRun).toBe(true);
      expect(report1.conversationFiles).toBe(true);
      expect(report1.checkAfter).toBe(true);
      expect(report1.standaloneSupported).toBe(true);
      expect(report1.setup.reused).toBe(false);
      expect(report1.setup.reuseReason).toBe("missing");
      expect(report1.setup.kept).toBe(true);
      expect(report1.setup.documentCount).toBe(smallDocCount);
      expect(report1.setup.englishCount).toBe(smallEnCount);
      expect(report1.setup.chineseCount).toBe(smallZhCount);
      expect(report1.setup.folderCount).toBe(LARGE_LIBRARY_FOLDER_COUNT);
      expect(report1.setup.writeFilesMs).not.toBeNull();
      expect(report1.setup.addAndIndexMs).not.toBeNull();
      expect(report1.setup.preparedFolderBytes).toBeGreaterThan(0);

      // 6 requests x 2 arms = 12 rows.
      expect(report1.results).toHaveLength(12);
      for (const row of report1.results) {
        expect(row.failed, `${row.arm}/${row.requestId}`).toBe(false);
        expect(row.errors, `${row.arm}/${row.requestId}`).toEqual([]);
        expect(row.score?.passed, `${row.arm}/${row.requestId}`).toBe(true);
        expect(row.firstTextMs, `${row.arm}/${row.requestId}`).not.toBeNull();
        expect(row.totalMs, `${row.arm}/${row.requestId}`).not.toBeNull();
        expect(row.toolCallsCount, `${row.arm}/${row.requestId}`).toBeGreaterThan(0);
        expect(row.filesOpenedCount, `${row.arm}/${row.requestId}`).toBeGreaterThan(0);
        expect(row.replyPreview.length, `${row.arm}/${row.requestId}`).toBeGreaterThan(0);
        expect(row.replyPreview.length, `${row.arm}/${row.requestId}`).toBeLessThanOrEqual(300);
        if (row.arm === "note") {
          expect(row.sendToProgramStartMs, row.requestId).not.toBeNull();
          expect(row.replyLeaks?.hasLeak, row.requestId).toBe(false);
        }
      }

      // Check after Request 2 ran in both EN and ZH with firstMarkMs and 3/3 sourced sentences.
      expect(report1.checkAfterResults).toHaveLength(2);
      for (const chk of report1.checkAfterResults) {
        expect(chk.endStatus, chk.requestId).toBe("ended");
        expect(chk.errors, chk.requestId).toEqual([]);
        expect(chk.firstMarkMs, chk.requestId).not.toBeNull();
        expect(chk.sentencesTotal, chk.requestId).toBe(3);
        expect(chk.sentencesWithSource, chk.requestId).toBe(3);
      }

      // Report sections and columns present.
      expect(md1).toContain("## Summary: Note vs Alone");
      expect(md1).toContain(`## Setup (${smallDocCount.toLocaleString("en-US")} Documents)`);
      expect(md1).toContain("## Per-request and arm details");
      expect(md1).toContain("## Check after Request 2 (Note arm)");
      expect(md1).toContain("Reused prepared data folder: **no**");
      expect(md1).toContain("Note Send->Start (s)");
      expect(md1).toContain("Reply (first 300 chars)");

      // Runs 2, 3, and 4 all reuse the prepared folder read-only and run in parallel:
      //   - Run 2: warm prepared-folder reuse without re-indexing
      //   - Run 3: program RPC error (every row fails with error text, never "0 facts, no errors")
      //   - Run 4: near-wrong figure + Note reply leak fault
      const errMd = join(scratch.root, "err.md");
      const errJson = join(scratch.root, "err.json");
      const faultMd = join(scratch.root, "fault.md");
      const faultJson = join(scratch.root, "fault.json");
      const [res2, resErr, resFault] = await Promise.all([
        runProfile(
          [
            "--program",
            "antigravity",
            "--shapes",
            "largeLibrary",
            "--conversation-files",
            "--langs",
            "en",
            "--keep-data",
            "--dry-run",
            "--data-dir",
            scratch.data,
            "--out",
            out2Md,
          ],
          join(scratch.root, "home-r2"),
          SMALL_LIBRARY_ENV,
        ),
        runProfile(
          [
            "--program",
            "antigravity",
            "--shapes",
            "largeLibrary",
            "--conversation-files",
            "--langs",
            "en",
            "--keep-data",
            "--dry-run",
            "--data-dir",
            scratch.data,
            "--out",
            errMd,
          ],
          join(scratch.root, "home-r3"),
          { ...SMALL_LIBRARY_ENV, EVAL_LARGE_LIBRARY_FAULT: "program-error" },
        ),
        runProfile(
          [
            "--program",
            "antigravity",
            "--shapes",
            "largeLibrary",
            "--conversation-files",
            "--langs",
            "en",
            "--keep-data",
            "--dry-run",
            "--data-dir",
            scratch.data,
            "--out",
            faultMd,
          ],
          join(scratch.root, "home-r4"),
          { ...SMALL_LIBRARY_ENV, EVAL_LARGE_LIBRARY_FAULT: "near-wrong,reply-leak" },
        ),
      ]);

      expect(res2.status, res2.stdout).toBe(0);
      const report2 = JSON.parse(readFileSync(out2Json, "utf8")) as LargeLibraryReport;
      const md2 = readFileSync(out2Md, "utf8");
      expect(report2.setup.reused).toBe(true);
      expect(report2.setup.reuseReason).toBe("matched");
      expect(report2.setup.writeFilesMs).toBeNull();
      expect(report2.setup.addAndIndexMs).toBeNull();
      expect(report2.results).toHaveLength(6);
      expect(report2.results.every((r) => !r.failed && r.score?.passed === true)).toBe(true);
      expect(md2).toContain("Reused prepared data folder: **yes**");

      // Cache invalidation when set hash or app version changes.
      const preparedDir = report2.setup.preparedDir;
      const manifestPath = join(preparedDir, "manifest.json");
      const manifest = JSON.parse(
        readFileSync(manifestPath, "utf8"),
      ) as PreparedLargeLibraryManifest;
      expect(
        await inspectPreparedCache(preparedDir, {
          seed: DEFAULT_LARGE_LIBRARY_SEED,
          libraryHash: manifest.libraryHash,
          appVersion: manifest.appVersion,
          documentCount: smallDocCount,
          folderCount: LARGE_LIBRARY_FOLDER_COUNT,
        }),
      ).toEqual({ valid: true, reason: "matched" });

      expect(
        await inspectPreparedCache(preparedDir, {
          seed: DEFAULT_LARGE_LIBRARY_SEED,
          libraryHash: "0".repeat(64),
          appVersion: manifest.appVersion,
          documentCount: smallDocCount,
          folderCount: LARGE_LIBRARY_FOLDER_COUNT,
        }),
      ).toEqual({ valid: false, reason: "hash-changed" });

      expect(
        await inspectPreparedCache(preparedDir, {
          seed: DEFAULT_LARGE_LIBRARY_SEED,
          libraryHash: manifest.libraryHash,
          appVersion: "9.9.9-changed",
          documentCount: smallDocCount,
          folderCount: LARGE_LIBRARY_FOLDER_COUNT,
        }),
      ).toEqual({ valid: false, reason: "version-changed" });

      expect(resErr.status).not.toBe(0);
      const errReport = JSON.parse(readFileSync(errJson, "utf8")) as LargeLibraryReport;
      const errMarkdown = readFileSync(errMd, "utf8");
      expect(errReport.setup.reused).toBe(true);
      expect(errReport.results).toHaveLength(6);
      for (const row of errReport.results) {
        expect(row.failed, `${row.arm}/${row.requestId}`).toBe(true);
        expect(row.score, `${row.arm}/${row.requestId}`).toBeNull();
        expect(row.errors.length, `${row.arm}/${row.requestId}`).toBeGreaterThan(0);
        expect(row.firstTextMs, `${row.arm}/${row.requestId}`).toBeNull();
        expect(row.totalMs, `${row.arm}/${row.requestId}`).toBeNull();
      }
      expect(errMarkdown).toContain("| failed |");
      expect(errMarkdown).not.toContain("facts:0/");

      expect(resFault.status, resFault.stdout).toBe(0);
      const faultReport = JSON.parse(readFileSync(faultJson, "utf8")) as LargeLibraryReport;
      const noteSingle = faultReport.results.find(
        (r) => r.arm === "note" && r.requestId === "single-en",
      );
      expect(noteSingle?.failed).toBe(false);
      expect(noteSingle?.score?.passed).toBe(false);
      expect(noteSingle?.score?.noNearWrong).toBe(false);
      expect(noteSingle?.score?.nearWrongFiguresFound).toEqual(["980 (2020)"]);
      expect(noteSingle?.replyLeaks?.hasLeak).toBe(true);
      expect(noteSingle?.replyLeaks?.paths).toContain("/tmp/leaked-report.md");
      expect(noteSingle?.replyLeaks?.toolNames).toContain("propose_changes");
      expect(noteSingle?.replyLeaks?.links.length).toBeGreaterThan(0);
    } finally {
      rmSync(scratch.root, { recursive: true, force: true });
    }
  }, 240_000);
});
