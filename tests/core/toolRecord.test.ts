import { describe, expect, test } from "vitest";
import type { AnswerToolCall, ConversationAnswer, ConversationMessage } from "../../src/core";
import { conversationContext, estimateTokens } from "../../src/core/answers/context";
import { toolRecord, toolRecordLines } from "../../src/core/answers/toolRecord";

const names = (mindId: string) => (mindId === "m1" ? "Tide notes" : null);

const call = (
  fields: Partial<AnswerToolCall> & Pick<AnswerToolCall, "tool" | "source">,
): AnswerToolCall => ({ id: fields.tool, input: {}, status: "done", resultCount: null, ...fields });

describe("The record of an Answer's Tool calls", () => {
  test("each call as what it did", () => {
    expect(
      toolRecordLines(
        [
          call({
            tool: "search_documents",
            source: "documents",
            input: { query: "tides" },
            resultCount: 8,
          }),
          call({
            tool: "read_document",
            source: "documents",
            input: { document: "Filing", pages: "12–13" },
            resultCount: 2,
          }),
          call({
            tool: "search_documents",
            source: "documents",
            input: { query: "moon" },
            status: "failed",
          }),
          call({
            tool: "read_web_page",
            source: "web",
            input: { url: "https://example.com" },
            webPage: { address: "https://example.com", documentId: "d", name: "Example" },
          }),
          call({
            tool: "book_boat",
            source: "connector",
            connector: { id: "c", name: "Boats" },
            status: "failed",
            approval: "denied",
          }),
          call({ tool: "sign_in", source: "connector", status: "failed", signInRequired: true }),
        ],
        names,
      ),
    ).toEqual([
      "- search_documents “tides”: 8 Passages",
      "- read_document “Filing” pages 12–13: 2 Passages",
      "- search_documents “moon”: failed",
      "- read_web_page https://example.com: saved as the Document “Example”",
      "- book_boat (the Connector “Boats”): the User denied it, so it wasn't made",
    ]);
  });

  test("the reply's Citations are listed in the record", () => {
    expect(toolRecord([], names, 9).split("\n").slice(2, -1)).toEqual([
      "- cite: 9 Citations in your reply; each reads as its source in brackets, like [Tides, p. 3]",
    ]);
  });

  // protects=an Answer with no calls adds no record, and one with calls is wrapped for the model; fails_when=an empty record is sent, or the block isn't marked; no_claim=none beyond protects.
  test("no calls, no record; otherwise one block", () => {
    expect(toolRecord([], names)).toBe("");
    expect(
      toolRecord(
        [
          call({
            tool: "search_documents",
            source: "documents",
            input: { query: "tides" },
            resultCount: 3,
          }),
        ],
        names,
      ),
    ).toBe(
      [
        "<tool-record>",
        "What the Tools of your Answer above really did, as IncarnaMind recorded it:",
        "- search_documents “tides”: 3 Passages",
        "</tool-record>",
      ].join("\n"),
    );
  });
});

describe("A record within the context's budget", () => {
  const KEPT_WITH_SEARCHES = 26;
  const searches = Array.from({ length: 12 }, (_, at) =>
    call({
      tool: "search_documents",
      source: "documents",
      input: { query: `tides and the moon, part ${at + 1}` },
      resultCount: 8,
    }),
  );
  const answer = (toolCalls: AnswerToolCall[], text: string): ConversationAnswer => ({
    kind: "answer",
    id: "a1",
    conversationId: "c",
    questionId: "q1",
    text,
    citations: [],
    figures: [],
    analyses: [],
    model: null,
    status: "done",
    errorKind: null,
    errorMessage: null,
    errorSignInRoute: null,
    errorTooLong: null,
    citationSupport: null,
    toolCalls,
    textOrigin: null,
    read: null,
    steps: null,
    createdAt: "2026-10-16T00:00:00.000Z",
    updatedAt: "2026-10-16T00:00:00.000Z",
  });
  const earlier = (reply: ConversationAnswer): ConversationMessage[] => [
    {
      kind: "question",
      id: "q1",
      conversationId: "c",
      text: "write a summary page",
      askedFrom: null,
      focus: null,
      scope: null,
      model: null,
      forcedSkill: null,
      analyse: false,
      quotes: [],
      createdAt: "2026-10-16T00:00:00.000Z",
    },
    reply,
  ];
  const QUESTION = "make it longer";
  const sent = (messages: ConversationMessage[], budget: number) =>
    conversationContext(messages, QUESTION, { budget, mindNames: names })
      .messages.map((message) => message.content)
      .join("\n\n");

  // protects=a record that doesn't fit its share of the budget is left out whole, never cut; fails_when=part of a record is sent; no_claim=none beyond protects.
  test("a record that doesn't fit is left out whole, never cut", () => {
    const reply = answer(searches, "The papers say the moon drives the tides. ".repeat(4));
    const record = toolRecord(searches, names);
    const budget = estimateTokens(QUESTION) + estimateTokens(record) - 20;

    const text = sent(earlier(reply), budget);

    expect(text).not.toContain("tool-record");
    expect(text).not.toContain("search_documents");
    expect(text.endsWith(QUESTION)).toBe(true);
  });

  /** A conversation of `turns` Questions, each Answer with `calls` and a reply as long as a paragraph. */
  const conversation = (
    turns: number,
    calls: (turn: number) => AnswerToolCall[],
    id = (turn: number) => `a${turn}`,
  ): ConversationMessage[] =>
    Array.from({ length: turns }, (_, at): ConversationMessage[] => {
      const reply = answer(calls(at), `Answer ${at + 1}. ${"Tides follow the moon. ".repeat(8)}`);
      const [question] = earlier(reply);
      return [
        { ...question, id: `q${at + 1}`, text: `Question ${at + 1}` } as ConversationMessage,
        { ...reply, id: id(at), questionId: `q${at + 1}` },
      ];
    }).flat();

  const keptAnswers = (text: string) => [...text.matchAll(/Answer (\d+)\. /g)].length;

  // protects=search-only records compete like Answer text: as many Answers are kept as before records had a share of the budget; fails_when=a conversation of searches keeps fewer Answers (it fell from 13 to 8 with a half-budget cap on every record); no_claim=none beyond protects.
  test("a conversation of searches keeps as many Answers as before", () => {
    const turns = conversation(30, () => searches.slice(0, 10));

    expect(keptAnswers(sent(turns, 6_000))).toBe(KEPT_WITH_SEARCHES);
  });
});

describe("Analysis waits in the record of earlier turns", () => {
  // protects=a "still starting" analysis wait is not an analysis and produces no "Analysis 0 ... unavailable" line in the record of earlier turns, while real analyses (done or failed/unavailable) keep their lines (#4213); fails_when=a still-starting wait emits a line or "Analysis 0"
  test("omits still-starting analysis waits from the record of earlier turns (#4213)", () => {
    const startingWait = call({
      tool: "run_analysis",
      source: "analysis",
      analysis: {
        title: "Revenue",
        documents: ["sales.csv"],
        end: "unavailable",
        reason: "starting",
      },
    });
    const busyWait = call({
      tool: "run_analysis",
      source: "analysis",
      analysis: {
        title: "Revenue",
        documents: ["sales.csv"],
        end: "unavailable",
        reason: "busy",
      },
    });
    const legacyZeroWait = call({
      tool: "run_analysis",
      source: "analysis",
      analysis: {
        number: 0,
        title: "Revenue",
        documents: ["sales.csv"],
        end: "unavailable",
        reason: "starting",
      },
    });
    const realUnavailable = call({
      tool: "run_analysis",
      source: "analysis",
      analysis: {
        number: 1,
        title: "Revenue",
        documents: ["sales.csv"],
        end: "unavailable",
        reason: "start",
      },
    });
    const realDone = call({
      tool: "run_analysis",
      source: "analysis",
      analysis: {
        number: 2,
        title: "Revenue",
        documents: ["sales.csv"],
        end: "done",
      },
    });

    expect(toolRecord([startingWait, busyWait, legacyZeroWait], names)).toBe("");
    expect(
      toolRecordLines([startingWait, busyWait, legacyZeroWait, realUnavailable, realDone], names),
    ).toEqual([
      "- run_analysis “Revenue” (Analysis 1, over “sales.csv”): unavailable",
      "- run_analysis “Revenue” (Analysis 2, over “sales.csv”): done",
    ]);
  });
});
