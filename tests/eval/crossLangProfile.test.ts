import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  type CrossLangReport,
  extractCrossLangSearchCalls,
  readCompleteTurnTrace,
  renderCrossLangMarkdown,
  runCrossLang,
  traceAvailableFor,
} from "../../eval/ownAiLive/crossLang";
import {
  buildBilingualLibraryDocs,
  CROSS_LANG_QUESTIONS,
  exactQuantity,
  sharedFiguresBetween,
} from "../../eval/ownAiLive/crossLangFixtures";
import type { LiveCoreHost } from "../../eval/ownAiLive/hostTypes";
import type { Document, NoteRequestInput, NoteTurnEvent } from "../../src/core/api";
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
          tracedQuestions: 1,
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
          traceStatus: "complete",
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
        expect(total.tracedQuestions).toBe(2);
        expect(total.foundAndCited).toBe(1);
        expect(total.foundWithoutCitation).toBe(0);
        expect(total.notFound).toBe(1);
        expect(total.laterOtherLangSearch).toBe(1);
      }
      expect(report.results.every((r) => r.traceStatus === "complete")).toBe(true);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }, 90_000);

  it("rejects quantities and dates embedded inside larger numbers", () => {
    const qty240 = exactQuantity("240");
    expect("The value is 240 units.").toMatch(qty240);
    expect("1,240 units").not.toMatch(qty240);
    expect("2400 units").not.toMatch(qty240);
    expect("240.5 units").not.toMatch(qty240);
    expect("0.240 units").not.toMatch(qty240);

    const matcher = (id: string, index: 0 | 1): RegExp => {
      const q = CROSS_LANG_QUESTIONS.find((each) => each.id === id);
      const re = q?.factMatchers[index];
      if (!re) throw new Error(`Missing matcher ${index} for ${id}`);
      return re;
    };

    expect("74,800 cubic meters on November 18, 2024").toMatch(matcher("en-01", 0));
    expect("74800 cubic meters").toMatch(matcher("en-01", 0));
    expect("蓄水量为74,800立方米").toMatch(matcher("en-01", 0));
    expect("174,800 cubic meters").not.toMatch(matcher("en-01", 0));
    expect("74,800.5 cubic meters").not.toMatch(matcher("en-01", 0));
    expect("74,8000 cubic meters").not.toMatch(matcher("en-01", 0));

    expect("86.4 km").toMatch(matcher("en-04", 0));
    expect("186.4 km").not.toMatch(matcher("en-04", 0));
    expect("86.45 km").not.toMatch(matcher("en-04", 0));
    expect("6 May 2025").toMatch(matcher("en-04", 1));
    expect("16 May 2025").not.toMatch(matcher("en-04", 1));
    expect("2025-05-061").not.toMatch(matcher("en-04", 1));

    expect("512 passengers").toMatch(matcher("en-08", 0));
    expect("1,512 passengers").not.toMatch(matcher("en-08", 0));
    expect("0.512 passengers").not.toMatch(matcher("en-08", 0));
    expect("512.5 passengers").not.toMatch(matcher("en-08", 0));

    expect("9 October 2024").toMatch(matcher("zh-01", 1));
    expect("19 October 2024").not.toMatch(matcher("zh-01", 1));

    expect("425 吨").toMatch(matcher("zh-06", 0));
    expect("1,425 吨").not.toMatch(matcher("zh-06", 0));
    expect("425.2 吨").not.toMatch(matcher("zh-06", 0));
  });

  it("waits for an async terminal trace event and marks timed-out traces incomplete", async () => {
    const work = mkdtempSync(join(tmpdir(), "im-4199-trace-wait-"));
    try {
      const tracePath = join(work, "turn-1.jsonl");
      const searchStart = JSON.stringify({
        at: "2026-12-13T20:00:00.000Z",
        elapsedMs: 10,
        event: "tool.start",
        data: { id: "1", name: "search", input: { query: "清水库 蓄水量" } },
      });
      const searchEnd = JSON.stringify({
        at: "2026-12-13T20:00:00.050Z",
        elapsedMs: 60,
        event: "tool.end",
        data: {
          id: "1",
          name: "search",
          result: { structuredContent: { passages: [], matched: { passages: 0, documents: 0 } } },
        },
      });
      const terminalEnd = JSON.stringify({
        at: "2026-12-13T20:00:00.200Z",
        elapsedMs: 200,
        event: "end",
        data: { outcome: "landed" },
      });

      writeFileSync(tracePath, `${searchStart}\n`, "utf8");
      setTimeout(() => {
        appendFileSync(tracePath, `${searchEnd}\n${terminalEnd}\n`, "utf8");
      }, 120);

      const completeRead = await readCompleteTurnTrace(tracePath, { maxWaitMs: 1_000, pollMs: 20 });
      expect(completeRead.complete).toBe(true);
      expect(extractCrossLangSearchCalls(completeRead.events)).toHaveLength(1);

      const incompletePath = join(work, "turn-incomplete.jsonl");
      writeFileSync(incompletePath, `${searchStart}\n`, "utf8");
      const incompleteRead = await readCompleteTurnTrace(incompletePath, {
        maxWaitMs: 80,
        pollMs: 20,
      });
      expect(incompleteRead.complete).toBe(false);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  it("distinguishes unavailable traces, incomplete batches, and unmatched model overrides", async () => {
    expect(traceAvailableFor("source", "antigravity")).toBe(true);
    expect(traceAvailableFor("app", "antigravity")).toBe(false);
    expect(traceAvailableFor("app", "claude-code")).toBe(true);
    expect(traceAvailableFor("app", "codex")).toBe(true);
    expect(traceAvailableFor("app", "opencode")).toBe(true);
    expect(traceAvailableFor("app", "goose")).toBe(false);

    const makeStubHost = (opts: {
      client: string;
      dropOneDoc?: boolean;
      duplicateDocId?: boolean;
      models?: { value: string; resolvedModel?: string }[];
      onAsk?: (input: NoteRequestInput) => void;
    }): LiveCoreHost => {
      const docs: Document[] = [];
      const listeners = new Set<(ev: NoteTurnEvent) => void>();
      let seq = 0;
      const host = {
        async createFolder() {
          return "folder-1";
        },
        async addDocuments(paths: string[]) {
          const slice = opts.dropOneDoc ? paths.slice(0, -1) : paths;
          const ids: string[] = [];
          for (const p of slice) {
            seq += 1;
            const id = opts.duplicateDocId && seq === 2 ? "doc-1" : `doc-${seq}`;
            ids.push(id);
            docs.push({
              id,
              name: basename(p),
              status: "ready",
            } as unknown as Document);
          }
          return ids;
        },
        async listDocuments() {
          return docs;
        },
        async setAgentsEnabled() {},
        async setOwnAiProgram() {},
        async createMind() {
          return "mind-1";
        },
        async listNoteAgents() {
          return [{ id: "pair-1", name: opts.client, client: opts.client }] as unknown as Awaited<
            ReturnType<LiveCoreHost["listNoteAgents"]>
          >;
        },
        async noteModels() {
          return {
            models: (opts.models ?? []).map((m) => ({
              value: m.value,
              label: m.value,
              ...(m.resolvedModel ? { resolvedModel: m.resolvedModel } : {}),
            })),
            chosen: false,
          } as unknown as Awaited<ReturnType<LiveCoreHost["noteModels"]>>;
        },
        async onNoteTurn(listener: (ev: NoteTurnEvent) => void) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        async askInNote(input: NoteRequestInput) {
          opts.onAsk?.(input);
          const ev = {
            conversationId: "conv-1",
            turnId: "turn-1",
            state: "landed",
            reply: CROSS_LANG_QUESTIONS[0]?.dryRunAnswerFact ?? "",
            citations: [],
            questions: [],
          } as unknown as NoteTurnEvent;
          setTimeout(() => {
            for (const fn of listeners) fn(ev);
          }, 10);
          return { kind: "started", conversationId: "conv-1", turnId: "turn-1" } as Awaited<
            ReturnType<LiveCoreHost["askInNote"]>
          >;
        },
        async noteTurnNow() {
          return null;
        },
        async close() {},
      };
      return host as unknown as LiveCoreHost;
    };

    const work = mkdtempSync(join(tmpdir(), "im-4199-runner-guards-"));
    try {
      const wireOut = join(work, "wire.jsonl");
      const dataDir = join(work, "data");
      mkdirSync(dataDir, { recursive: true });

      await expect(
        runCrossLang({
          openHost: async () => ({
            host: makeStubHost({ client: "antigravity", dropOneDoc: true }),
            runDataDir: dataDir,
          }),
          workspaceDir: join(work, "ws-drop"),
          programId: "antigravity",
          programTitle: "Antigravity",
          hostKind: "source",
          dryRun: true,
          wireOut,
          docCounts: [20],
          questionsPerDirection: 1,
          langs: ["en"],
          timeoutMs: 5_000,
        }),
      ).rejects.toThrow(/returned 19 of 20 Documents/);

      await expect(
        runCrossLang({
          openHost: async () => ({
            host: makeStubHost({ client: "antigravity", duplicateDocId: true }),
            runDataDir: dataDir,
          }),
          workspaceDir: join(work, "ws-dup"),
          programId: "antigravity",
          programTitle: "Antigravity",
          hostKind: "source",
          dryRun: true,
          wireOut,
          docCounts: [20],
          questionsPerDirection: 1,
          langs: ["en"],
          timeoutMs: 5_000,
        }),
      ).rejects.toThrow(/Expected 20 distinct Documents.*got 19/);

      let askedCount = 0;
      await expect(
        runCrossLang({
          openHost: async () => ({
            host: makeStubHost({
              client: "claude-code",
              models: [{ value: "haiku", resolvedModel: "claude-haiku-4-5-20251001" }],
              onAsk: () => {
                askedCount += 1;
              },
            }),
            runDataDir: dataDir,
          }),
          workspaceDir: join(work, "ws-model"),
          programId: "claude-code",
          programTitle: "Claude Code",
          hostKind: "source",
          dryRun: true,
          wireOut,
          docCounts: [20],
          questionsPerDirection: 1,
          langs: ["en"],
          model: "sonnet-missing",
          timeoutMs: 5_000,
        }),
      ).rejects.toThrow(/--model sonnet-missing is not offered by claude-code/);
      expect(askedCount).toBe(0);

      let passedModel: string | undefined;
      const incompleteReport = await runCrossLang({
        openHost: async () => ({
          host: makeStubHost({
            client: "claude-code",
            models: [{ value: "haiku", resolvedModel: "claude-haiku-4-5-20251001" }],
            onAsk: (input) => {
              passedModel = input.model;
            },
          }),
          runDataDir: dataDir,
        }),
        workspaceDir: join(work, "ws-incomplete"),
        programId: "claude-code",
        programTitle: "Claude Code",
        hostKind: "source",
        dryRun: true,
        wireOut,
        docCounts: [20],
        questionsPerDirection: 1,
        langs: ["en"],
        model: "claude-haiku-4-5-20251001",
        timeoutMs: 5_000,
        traceWaitMs: 60,
      });
      expect(passedModel).toBe("haiku");
      expect(incompleteReport.results[0]?.traceStatus).toBe("incomplete");
      expect(incompleteReport.results[0]?.errors).toContain(
        "Request trace did not reach its end marker before deadline",
      );
      expect(incompleteReport.totals[0]?.tracedQuestions).toBe(0);
      const incompleteMd = renderCrossLangMarkdown(incompleteReport);
      expect(incompleteMd).toContain("| incomplete trace | incomplete | incomplete |");
      expect(incompleteMd).toContain("| 0/0 traced |");

      const appReport = await runCrossLang({
        openHost: async () => ({
          host: makeStubHost({ client: "antigravity" }),
          runDataDir: dataDir,
        }),
        workspaceDir: join(work, "ws-app"),
        programId: "antigravity",
        programTitle: "Antigravity",
        hostKind: "app",
        dryRun: true,
        wireOut,
        docCounts: [20],
        questionsPerDirection: 1,
        langs: ["en"],
        timeoutMs: 5_000,
      });
      expect(appReport.results[0]?.traceStatus).toBe("unavailable");
      expect(appReport.results[0]?.errors).toEqual([]);
      expect(appReport.totals[0]?.tracedQuestions).toBe(0);
      const appMd = renderCrossLangMarkdown(appReport);
      expect(appMd).toContain("| unavailable | unavailable | unavailable |");
      expect(appMd).toContain("| unavailable |");
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
});
