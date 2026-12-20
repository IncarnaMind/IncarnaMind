/**
 * Timing each step of an Answer in the evaluation (#488): the first-text rule,
 * the written-twice check, the summaries, and that recording sends the model
 * exactly what it would be sent without it.
 */
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { type CitationRun,  summariseGroup } from "../../eval/lib/citations";
import {  readConfig } from "../../eval/lib/config";
import type { EvalQuestion } from "../../eval/lib/evaluationSet";
import { expectedCounts, summariseHanded } from "../../eval/lib/handed";
import { type EvalReport,  writeReports } from "../../eval/lib/report";
import { GATING_MODE, summarise } from "../../eval/lib/retrieval";
import {
  type AnswerTiming,
  answerOptionsOf,
  
  
  firstKeptText,
  isWrittenTwice,
  spreadOf,
  summariseTiming,
} from "../../eval/lib/timing";
import { timingLine, timingTable } from "../../eval/lib/timingReport";

const SPRING = "Spring tides happen at new moon and at full moon.";

const QUESTION: EvalQuestion = {
  id: "en-01",
  language: "en",
  crossLingual: false,
  question: "When are spring tides?",
  expected: { document: "tides", pages: [2, 2], quote: SPRING },
};

const CHAT = {
  kind: "ollama",
  modelId: "local-model",
  apiKey: null,
  baseUrl: null,
  numCtx: null,
  endpoint: null,
  citing: null,
} as const;







describe("The first text of an Answer", () => {
  test("is the first text that stays: a preamble taken back doesn't count", () => {
    const events = [
      { type: "text-delta", atMs: 400, length: 20 },
      { type: "text-retracted", atMs: 1_200, length: 20 },
      { type: "text-delta", atMs: 4_400, length: 30 },
      { type: "text-delta", atMs: 4_900, length: 10 },
    ] as const;
    expect(firstKeptText(events)).toBe(4_400);
  });

  test("counts a preamble only partly taken back, and none when everything is", () => {
    expect(
      firstKeptText([
        { type: "text-delta", atMs: 300, length: 25 },
        { type: "text-retracted", atMs: 900, length: 10 },
      ]),
    ).toBe(300);
    expect(
      firstKeptText([
        { type: "text-delta", atMs: 300, length: 25 },
        { type: "text-retracted", atMs: 900, length: 25 },
      ]),
    ).toBeNull();
    expect(firstKeptText([])).toBeNull();
  });
});

describe("The written-twice check", () => {
  const ANSWER = "Spring tides come at new moon and at full moon.";

  test("finds a paragraph said again, Citation markers aside", () => {
    expect(isWrittenTwice(`${ANSWER} [^1]\n\n${ANSWER}`)).toBe(true);
    expect(isWrittenTwice(`${ANSWER}[^1]\n${ANSWER.toUpperCase()}  [^2]`)).toBe(true);
  });

  test("leaves Answers alone that repeat nothing, or only something short", () => {
    expect(isWrittenTwice(`${ANSWER}\n\nNeap tides are smaller.`)).toBe(false);
    expect(isWrittenTwice("Yes.\n\nYes.")).toBe(false);
    expect(isWrittenTwice("")).toBe(false);
  });
});


describe("Tuning the search Tool for Answers", () => {
  test("INCARNAMIND_EVAL_RERANK_DEPTH takes a number or off, and INCARNAMIND_EVAL_MAX_PASSAGES a number", () => {
    expect(readConfig("/repo", {})).toMatchObject({ rerankDepth: null, maxPassages: null });
    expect(
      readConfig("/repo", {
        INCARNAMIND_EVAL_RERANK_DEPTH: "20",
        INCARNAMIND_EVAL_MAX_PASSAGES: "12",
      }),
    ).toMatchObject({ rerankDepth: 20, maxPassages: 12 });
    expect(readConfig("/repo", { INCARNAMIND_EVAL_RERANK_DEPTH: "off" }).rerankDepth).toBe("off");
    expect(() => readConfig("/repo", { INCARNAMIND_EVAL_RERANK_DEPTH: "none" })).toThrow(
      "INCARNAMIND_EVAL_RERANK_DEPTH must be a whole number",
    );
    expect(() => readConfig("/repo", { INCARNAMIND_EVAL_MAX_PASSAGES: "0" })).toThrow(
      "INCARNAMIND_EVAL_MAX_PASSAGES must be a whole number",
    );
  });



  test("is read from the run's settings", () => {
    expect(answerOptionsOf({ chat: null, rerankDepth: null, maxPassages: null })).toEqual({
      answerSearch: {},
      recordTimings: false,
    });
    expect(answerOptionsOf({ chat: CHAT, rerankDepth: "off", maxPassages: 12 })).toEqual({
      answerSearch: { rerankDepth: "off", maxPassages: 12 },
      recordTimings: true,
    });
  });
});

const timing = (totalMs: number, extra: Partial<AnswerTiming> = {}): AnswerTiming => ({
  loadAverage: 2,
  totalMs,
  firstTextMs: totalMs / 2,
  writtenTwice: false,
  modelCalls: [
    {
      startMs: 0,
      firstByteMs: 600,
      endMs: 1_300,
      inputTokens: 2_000,
      cachedInputTokens: 0,
      outputTokens: 180,
    },
    {
      startMs: 1_400,
      firstByteMs: 2_100,
      endMs: 3_600,
      inputTokens: 14_000,
      cachedInputTokens: 2_000,
      outputTokens: 440,
    },
  ],
  searches: [{ startMs: 1_200, endMs: 1_450, rerankMs: 200, passages: 8 }],
  ...extra,
});

const reportOf = (citations: CitationRun) =>
  ({
    result: "pass",
    failures: [],
    run: {
      startedAt: "2026-10-12T08:00:00.000Z",
      seconds: 1,
      commit: "",
      node: "",
      platform: "",
      cpu: "",
    },
    evaluationSet: {
      source: "",
      hitRule: "",
      questions: { gating: { en: 1, zh: 0 }, crossLingual: 0, paraphrase: 0 },
    },
    documents: [],
    retrieval: {
      topK: 5,
      gatingMode: GATING_MODE,
      runs: [
        {
          embedding: "multilingual-e5-small (built-in)",
          gating: true,
          passageCount: 1,
          processingSeconds: 1,
          questions: [],
          summary: summarise([]),
        },
      ],
    },
    citations,
    formats: { skipped: "INCARNAMIND_EVAL_FORMATS is off." },
  }) satisfies EvalReport;

describe("The reports", () => {

  test("have no timing section without a chat model's Answers", async () => {
    const results = await mkdtemp(join(tmpdir(), "timing-report-"));
    const run = {
      model: "ollama/x",
      service: null,
      gating: false,
      subset: null,
      overrides: [],
      minCitations: 1,
      rounds: 1,
      answers: [],
      summary: {
        en: summariseGroup([]),
        zh: summariseGroup([]),
        crossLingual: summariseGroup([]),
        paraphrase: summariseGroup([]),
      },
      failures: [],
    } satisfies CitationRun;

    const dir = await writeReports(reportOf(run), results, "/");

    expect(await readFile(join(dir, "report.md"), "utf8")).not.toContain("Where the time went");
  });
});

describe("The summaries", () => {
  test("give the median and 95th percentile, and leave out what was never measured", () => {
    expect(spreadOf([])).toBeNull();
    expect(spreadOf([1, 2, 3, 4, 100])).toEqual({ median: 3, p95: 100, n: 5 });

    const summary = summariseTiming([
      { timing: timing(4_000) },
      { timing: timing(6_000, { writtenTwice: true, firstTextMs: null }) },
      { timing: null },
      {},
    ]);

    expect(summary).toMatchObject({
      answers: 2,
      loadAverage: 2,
      whole: { median: 5, p95: 6, n: 2 },
      firstText: { median: 2, p95: 2, n: 1 },
      modelCallsPerAnswer: 2,
      searchesPerAnswer: 1,
      writtenTwice: 1,
      reranker: { median: 0.2 },
    });
    expect(summary?.modelCallsByOrder[0]?.wait?.median).toBeCloseTo(0.6);
    expect(summary?.modelCallsByOrder[3]?.duration).toBeNull();
    expect(summary?.tokensPerCall).toEqual({ input: 8_000, cachedInput: 1_000, output: 310 });
    expect(summariseTiming([{}])).toBeNull();
  });

  test("count the Answers whose searches handed over, and whose Citations cover, what the Question needs", () => {
    expect(summariseHanded([{}, { expected: null }])).toBeNull();
    expect(
      summariseHanded([
        { expected: { needed: 2, handed: 2, cited: 1 } },
        { expected: { needed: 1, handed: 0, cited: 0 } },
        { expected: { needed: 1, handed: 1, cited: 1 } },
      ]),
    ).toEqual({ answers: 3, handed: 2, cited: 1 });
  });

  test("read a Question's expected Passages from every one it needs, and none when it needs none", () => {
    const lookup = () => undefined;
    expect(expectedCounts({ ...QUESTION, expectedAll: [] }, lookup, [], [])).toBeNull();
    expect(
      expectedCounts(
        { ...QUESTION, expected: { document: "", pages: [1, 1], quote: "" } },
        lookup,
        [],
        [],
      ),
    ).toBeNull();
  });

  test("show in the report's table and in one line, and nothing without timings", () => {
    const summary = summariseTiming([{ timing: timing(4_000) }]);
    const table = timingTable([
      { label: "English", timing: summary, handed: { answers: 1, handed: 1, cited: 1 } },
      { label: "Chinese", timing: null },
    ]);

    expect(table[0]).toBe("| Median (95th percentile) | English | Chinese |");
    expect(table).toContain("| **Whole Answer** | 4.00 s (95th 4.00 s) | – |");
    expect(table).toContain("| A search handed every Passage the Question needs | 1/1 | – |");
    expect(timingTable([{ label: "English", timing: null }])).toEqual([]);
    expect(timingLine(summary)).toContain(
      "4.00 s (95th 4.00 s) an Answer, first text 2.00 s, 2.0 model calls",
    );
    expect(timingLine(null)).toBeNull();
  });
});
