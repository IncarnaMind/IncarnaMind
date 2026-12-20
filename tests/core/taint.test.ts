/**
 * Taint, recorded only (#64; docs/designs/agent-extensibility.md §4.6): a Run
 * records when it has read untrusted content. Tools declare whether their
 * results are untrusted; the Answer's Tool-calling loop marks its Run tainted
 * after the first call of one that returned some, above the Run engine, and
 * tells the gate of each call after it; the gate hands it to approvals, and
 * the approval request carries it. What asks and what runs doesn't change
 * (see approvalDecision.test.ts).
 */
import { describe, expect, test } from "vitest";
import {
  type AnswerTools,
  createAiSdkAnswerEngine,
  documentTools,
} from "../../src/core/answers/engine";
import type { Tool } from "../../src/core/tools";
import { type ModelCall, scriptedModel } from "../helpers/models";

const QUESTION = "Book me a boat from Dover at high water.";
const BOOK = "tides__book_boat";

const book: Tool = {
  name: BOOK,
  description: "Book a boat trip.",
  inputSchema: {
    type: "object",
    properties: { place: { type: "string", description: "Where from." } },
    required: ["place"],
  },
  provider: { kind: "connector", id: "connector-1", name: "Tides" },
  providerTool: "book_boat",
  effects: () => {
    const scope = { kind: "service" as const, serviceId: "connector:connector-1", name: "Tides" };
    return [
      { action: "write", scope },
      { action: "network", scope },
    ];
  },
  untrustedResult: true,
  call: async () => "Booked a boat trip from Dover.",
};

const trustedTool: Tool = {
  name: "read_own_note",
  description: "Reads a trusted local note.",
  inputSchema: {
    type: "object",
    properties: { name: { type: "string" } },
    required: ["name"],
  },
  provider: { kind: "minds", id: "minds", name: "Notes" },
  providerTool: "read_own_note",
  effects: () => [],
  untrustedResult: false,
  call: async (input) => `Note ${String(input.name)}`,
};

/** Documents that hold `documentCount` Documents, whose every search finds `passageCount` Passages. */
const documentsFinding = (passageCount: number, documentCount = 1): AnswerTools => ({
  documentCount,
  searchDocuments: async () =>
    passageCount > 0
      ? {
          text: '<passage id="P1" document="Tides">\nHigh water at Dover is at six.\n</passage>',
          passageCount,
        }
      : { text: "No Passages in the User's Documents match this search.", passageCount: 0 },
  cite: () => "Recorded.",
});

/**
 * Has the Answer engine answer a model that makes `calls`, one per model
 * call, then writes. Returns what the gate was told of each call: its Tool,
 * and whether the Run had read untrusted content before it.
 */
async function gated(
  documents: AnswerTools,
  calls: { tool: string; input: Record<string, unknown> }[],
  tools: Tool[] = [book],
) {
  const model = scriptedModel((call: ModelCall) => {
    const next = calls[call.index];
    return next ? { calls: [next] } : { text: "Booked." };
  });
  const seen: { tool: string; tainted: boolean }[] = [];
  const events: string[] = [];
  for await (const event of createAiSdkAnswerEngine().generate({
    instructions: () => "Answer from the Documents.",
    messages: [{ role: "user", content: QUESTION }],
    question: QUESTION,
    model,
    documents,
    tools,
    gate: async (tool, { tainted }) => {
      seen.push({ tool: tool.name, tainted });
      return { run: true };
    },
    support: "tools",
    signal: new AbortController().signal,
  })) {
    events.push(event.type);
  }
  expect(events.at(-1)).toBe("finished");
  return seen;
}

const SEARCH = { tool: "search_documents", input: { query: "high water Dover" } };
const BOOKING = { tool: BOOK, input: { place: "Dover" } };

describe("Tools declare whether their results are untrusted", () => {
  test("the Documents' Passages are; cite's reply isn't", () => {
    const { search, cite } = documentTools(documentsFinding(1), {
      fit: (found) => found,
      searched: () => undefined,
      cited: () => undefined,
    });

    expect(
      Object.fromEntries([search, cite].map((each) => [each.name, each.untrustedResult])),
    ).toEqual({
      search_documents: true,
      cite: false,
    });
  });
});

describe("A Run is tainted once it has read untrusted content", () => {
  test("after Document search returns Passages, the next gated call sees taint; the search itself didn't", async () => {
    expect(await gated(documentsFinding(2), [SEARCH, BOOKING])).toEqual([
      { tool: "search_documents", tainted: false },
      { tool: BOOK, tainted: true },
    ]);
  });

  test("a search that found no Passages leaves it clean", async () => {
    expect(await gated(documentsFinding(0), [SEARCH, BOOKING])).toEqual([
      { tool: "search_documents", tainted: false },
      { tool: BOOK, tainted: false },
    ]);
  });

  test("with no Documents it stays clean: calling a trusted Tool doesn't taint it", async () => {
    const calls = [{ tool: "read_own_note", input: { name: "tide-tables" } }, BOOKING];

    expect(await gated(documentsFinding(0, 0), calls, [trustedTool, book])).toEqual([
      { tool: "read_own_note", tainted: false },
      { tool: BOOK, tainted: false },
    ]);
  });
});
