import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  type CrossLangReport,
  extractCrossLangSearchCalls,
  renderCrossLangMarkdown,
} from "../../eval/ownAiLive/crossLang";
import {
  buildBilingualLibraryDocs,
  CROSS_LANG_QUESTIONS,
  sharedFiguresBetween,
} from "../../eval/ownAiLive/crossLangFixtures";
import { detectLanguage } from "../../src/core/documents/textLanguage";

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

describe("cross-lang live profile shape (#4199)", () => {
  it("keeps all 20 questions lexically and numerically disjoint from their needles and filler", () => {
    expect(CROSS_LANG_QUESTIONS).toHaveLength(20);
    const enQuestions = CROSS_LANG_QUESTIONS.filter((q) => q.direction === "en-to-zh");
    const zhQuestions = CROSS_LANG_QUESTIONS.filter((q) => q.direction === "zh-to-en");
    expect(enQuestions).toHaveLength(10);
    expect(zhQuestions).toHaveLength(10);

    for (const q of CROSS_LANG_QUESTIONS) {
      expect(sharedFiguresBetween(q.prompt, q.needleContent), q.id).toEqual([]);
      expect(q.prompt, `${q.id} prompt should carry no digits`).not.toMatch(/\d/);
      if (q.lang === "en") {
        expect(q.prompt, `${q.id} EN prompt has no Han chars`).not.toMatch(/\p{Script=Han}/u);
        expect(q.needleContent, `${q.id} ZH needle has no Latin letters`).not.toMatch(
          /\p{Script=Latin}/u,
        );
        expect(q.needleFilename.replace(/\.md$/, ""), `${q.id} ZH filename`).not.toMatch(
          /\p{Script=Latin}/u,
        );
        expect(detectLanguage(q.needleContent), q.id).toBe("Chinese");
      } else {
        expect(q.prompt, `${q.id} ZH prompt has no Latin letters`).not.toMatch(/\p{Script=Latin}/u);
        expect(q.needleContent, `${q.id} EN needle has no Han chars`).not.toMatch(
          /\p{Script=Han}/u,
        );
        expect(q.needleFilename, `${q.id} EN filename`).not.toMatch(/\p{Script=Han}/u);
        expect(detectLanguage(q.needleContent), q.id).toBe("English");
      }
      for (const re of q.factMatchers) {
        expect(q.dryRunAnswerFact, `${q.id} dry-run fact matches ${re}`).toMatch(re);
      }
    }

    const docs = buildBilingualLibraryDocs(200);
    expect(docs).toHaveLength(200);
    expect(docs.filter((d) => d.language === "English")).toHaveLength(100);
    expect(docs.filter((d) => d.language === "Chinese")).toHaveLength(100);
    expect(new Set(docs.map((d) => d.filename)).size).toBe(200);
    expect(new Set(docs.map((d) => d.content)).size).toBe(200);

    const fillers = docs.filter((d) => d.needleQuestionId === null);
    for (const filler of fillers) {
      expect(detectLanguage(filler.content), filler.filename).toBe(filler.language);
      for (const q of CROSS_LANG_QUESTIONS) {
        const matchedAll = q.factMatchers.every((re) => re.test(filler.content));
        expect(matchedAll, `filler ${filler.filename} collided with ${q.id}`).toBe(false);
      }
    }
  });

  it("extracts search languages/note when present and handles their absence on main", () => {
    const calls = extractCrossLangSearchCalls([
      {
        at: "2026-12-13T20:00:00.000Z",
        elapsedMs: 10,
        event: "tool.start",
        data: { id: "1", name: "search", input: { query: "clear-water reservoir" } },
      },
      {
        at: "2026-12-13T20:00:00.050Z",
        elapsedMs: 60,
        event: "tool.end",
        data: {
          id: "1",
          name: "search",
          result: {
            structuredContent: {
              passages: [],
              matched: { passages: 0, documents: 0 },
            },
          },
        },
      },
      {
        at: "2026-12-13T20:00:00.100Z",
        elapsedMs: 110,
        event: "tool.start",
        data: { id: "2", name: "search", input: { query: "清水库 蓄水量" } },
      },
      {
        at: "2026-12-13T20:00:00.150Z",
        elapsedMs: 160,
        event: "tool.end",
        data: {
          id: "2",
          name: "search",
          result: {
            structuredContent: {
              passages: [{ documentId: "doc-1", text: "74,800" }],
              matched: { passages: 1, documents: 1 },
              languages: "Chinese (100) and English (100)",
              note: "Documents in scope are in Chinese (100) and English (100).",
            },
          },
        },
      },
    ]);
    expect(calls).toEqual([
      {
        query: "clear-water reservoir",
        queryLanguage: "English",
        matchedDocuments: 0,
        languages: null,
        note: null,
      },
      {
        query: "清水库 蓄水量",
        queryLanguage: "Chinese",
        matchedDocuments: 1,
        languages: "Chinese (100) and English (100)",
        note: "Documents in scope are in Chinese (100) and English (100).",
      },
    ]);

    const mainOnlyReport: CrossLangReport = {
      program: "antigravity",
      title: "Antigravity CLI",
      host: "source",
      dryRun: true,
      docCounts: [200],
      questionsPerDirection: 1,
      langs: ["en"],
      startedAt: "2026-12-13T20:00:00.000Z",
      finishedAt: "2026-12-13T20:00:02.000Z",
      builds: [
        {
          docCount: 200,
          englishDocs: 100,
          chineseDocs: 100,
          needleDocs: 20,
          writeFilesSec: 0.05,
          addAndIndexSec: 0.95,
          totalBuildSec: 1.0,
        },
      ],
      totals: [
        {
          docCount: 200,
          direction: "en-to-zh",
          questions: 1,
          foundAndCited: 0,
          foundWithoutCitation: 0,
          notFound: 1,
          laterOtherLangSearch: 0,
          medianSec: 1.0,
          meanTurns: 2,
        },
      ],
      results: [
        {
          docCount: 200,
          id: "en-01",
          index: 1,
          direction: "en-to-zh",
          lang: "en",
          needleLang: "Chinese",
          needleFilename: "清水库滤池大修验收纪要.md",
          sharesFigureWithNeedle: false,
          sharedFigures: [],
          wallSec: 1.0,
          modelTurns: 2,
          searchCalls: calls.slice(0, 1),
          searchedOtherLanguage: false,
          laterSearchInOtherLanguage: false,
          citedNeedle: false,
          citedDocuments: [],
          statedFact: false,
          replyLanguage: "English",
          outcome: "not-found",
          replyPreview: "Not found.",
          errors: [],
        },
      ],
    };
    const md = renderCrossLangMarkdown(mainOnlyReport);
    expect(md).toContain("Shared figures between question and needle**: none (0/1)");
    expect(md).toContain("| 200 | en-to-zh | en-01 |");
    expect(md).toContain("| — |");
  });

  it("runs the 200-Document dry-run end to end with one scripted miss and one scripted hit per direction", () => {
    const work = mkdtempSync(join(tmpdir(), "im-4199-cross-lang-"));
    try {
      const outMd = join(work, "cross-lang.md");
      const outJson = join(work, "cross-lang.json");
      const res = runProfile([
        "--program",
        "antigravity",
        "--shapes",
        "cross-lang",
        "--docs",
        "200",
        "--questions",
        "2",
        "--dry-run",
        "--data-dir",
        join(work, "data"),
        "--out",
        outMd,
      ]);
      expect(res.status, res.stdout).toBe(0);

      const report = JSON.parse(readFileSync(outJson, "utf8")) as CrossLangReport;
      expect(report.builds).toHaveLength(1);
      expect(report.builds[0]?.docCount).toBe(200);
      expect(report.builds[0]?.englishDocs).toBe(100);
      expect(report.builds[0]?.chineseDocs).toBe(100);
      expect(report.builds[0]?.needleDocs).toBe(20);
      expect(report.builds[0]?.totalBuildSec).toBeGreaterThan(0);

      expect(report.results).toHaveLength(4);
      expect(report.results.every((r) => r.errors.length === 0)).toBe(true);
      expect(report.results.every((r) => !r.sharesFigureWithNeedle)).toBe(true);

      const byId = new Map(report.results.map((r) => [r.id, r]));
      const enMiss = byId.get("en-01");
      const enHit = byId.get("en-02");
      const zhMiss = byId.get("zh-01");
      const zhHit = byId.get("zh-02");

      expect(enMiss?.outcome).toBe("not-found");
      expect(enMiss?.laterSearchInOtherLanguage).toBe(false);
      expect(enMiss?.citedNeedle).toBe(false);
      expect(enMiss?.statedFact).toBe(false);
      expect(enMiss?.replyLanguage).toBe("English");
      expect(enMiss?.searchCalls[0]?.languages).toBe("Chinese (100) and English (100)");
      expect(enMiss?.searchCalls[0]?.note).toContain("Chinese (100) and English (100)");

      expect(enHit?.outcome).toBe("found-and-cited");
      expect(enHit?.laterSearchInOtherLanguage).toBe(true);
      expect(enHit?.citedNeedle).toBe(true);
      expect(enHit?.statedFact).toBe(true);
      expect(enHit?.replyLanguage).toBe("English");
      expect(enHit?.searchCalls).toHaveLength(2);
      expect(enHit?.searchCalls[1]?.queryLanguage).toBe("Chinese");

      expect(zhMiss?.outcome).toBe("not-found");
      expect(zhMiss?.laterSearchInOtherLanguage).toBe(false);
      expect(zhMiss?.citedNeedle).toBe(false);
      expect(zhMiss?.statedFact).toBe(false);
      expect(zhMiss?.replyLanguage).toBe("Chinese");
      expect(zhMiss?.searchCalls[0]?.languages).toBe("Chinese (100) and English (100)");

      expect(zhHit?.outcome).toBe("found-and-cited");
      expect(zhHit?.laterSearchInOtherLanguage).toBe(true);
      expect(zhHit?.citedNeedle).toBe(true);
      expect(zhHit?.statedFact).toBe(true);
      expect(zhHit?.replyLanguage).toBe("Chinese");
      expect(zhHit?.searchCalls).toHaveLength(2);
      expect(zhHit?.searchCalls[1]?.queryLanguage).toBe("English");

      expect(report.totals).toHaveLength(2);
      for (const total of report.totals) {
        expect(total.foundAndCited).toBe(1);
        expect(total.foundWithoutCitation).toBe(0);
        expect(total.notFound).toBe(1);
        expect(total.laterOtherLangSearch).toBe(1);
      }
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }, 90_000);
});
