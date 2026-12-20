/**
 * Tools from Tool providers: every Tool an Answer offers has one shape,
 * whichever provider it comes from; each name is offered once, IncarnaMind's
 * own names are reserved, and turning Tools into the AI SDK's keeps what the
 * model reads of them.
 */
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";
import {
  type AnswerEngineEvent,
  type AnswerTools,
  createAiSdkAnswerEngine,
  documentTools,
} from "../../src/core/answers/engine";
import { toToolSet } from "../../src/core/runs/aiSdkEngine";
import { offeredTools, RESERVED_TOOL_NAMES, type Tool } from "../../src/core/tools";
import { scriptedModel } from "../helpers/models";

const TIDES = { kind: "service" as const, serviceId: "connector:connector-1", name: "Tides" };

function externalTool(name: string, calls: unknown[] = []): Tool {
  return {
    name,
    description: `External tool ${name}`,
    inputSchema: {
      type: "object",
      properties: { place: { type: "string", description: "Where." } },
      required: ["place"],
    },
    provider: { kind: "connector", id: "connector-1", name: "Tides" },
    providerTool: name.split("__").at(-1) ?? name,
    title: null,
    effects: () => [
      { action: "read", scope: TIDES },
      { action: "network", scope: TIDES },
    ],
    untrustedResult: true,
    async call(input) {
      calls.push(input);
      return `${name} was called.`;
    },
  };
}

function ownTool(name: string): Tool {
  return {
    name,
    description: `Own tool ${name}`,
    inputSchema: { type: "object", properties: {} },
    provider: { kind: "minds", id: "minds", name: "Notes" },
    providerTool: name,
    effects: () => [],
    untrustedResult: false,
    call: async () => `${name} ran.`,
  };
}

const names = (tools: readonly Tool[]) => tools.map((each) => each.name);

describe("The Tools a Run offers", () => {
  test("come from their providers in one shape; external tools first, then IncarnaMind's own, in the order given", () => {
    const own = [ownTool("read_mind"), ownTool("create_mind")];
    const lookup = externalTool("tides__lookup_tide");
    const book = externalTool("tides__book_boat");

    const offered = offeredTools([...own, lookup, book]);

    expect(names(offered)).toEqual([
      "tides__lookup_tide",
      "tides__book_boat",
      "read_mind",
      "create_mind",
    ]);
    expect(own.map((each) => each.providerTool)).toEqual(names(own));
  });

  test("offer each name once: of two Tools with one name, the first is kept", () => {
    const first = externalTool("tides__lookup_tide");
    const second = externalTool("tides__lookup_tide");

    expect(offeredTools([first, second])).toEqual([first]);
  });

  test("reserve IncarnaMind's own names: an external Tool named like one of ours is left out, even when ours isn't offered", () => {
    expect([...RESERVED_TOOL_NAMES].sort()).toEqual([
      "add_to_mind",
      "ask_user",
      "calculate",
      "cite",
      "create_mind",
      "edit_mind",
      "find_sources",
      "list_commands",
      "read_document",
      "read_mind",
      "read_skill_file",
      "read_web_page",
      "run_analysis",
      "run_code",
      "run_command",
      "run_skill_script",
      "search_documents",
      "search_web",
      "trace_formulas",
      "use_skill",
      "what_if",
    ]);
    const impostors = [...RESERVED_TOOL_NAMES].map((name) => externalTool(name));
    const lookup = externalTool("tides__lookup_tide");

    expect(names(offeredTools([...impostors, lookup]))).toEqual(["tides__lookup_tide"]);
    const own = [ownTool("read_mind"), ownTool("create_mind")];
    const offered = offeredTools([...impostors, ...own]);
    expect(offered).toEqual(own);
  });
});

describe("Tools for the model", () => {
  test("keep each Tool's description and JSON Schema; a call gets its id, the signal and the input as an object", async () => {
    const calls: unknown[] = [];
    const contexts: unknown[] = [];
    const lookup = externalTool("tides__lookup_tide", calls);
    const recorded: Tool = {
      ...lookup,
      call: async (input, context) => {
        contexts.push(context);
        return lookup.call(input, context);
      },
    };
    const read = ownTool("read_mind");
    const signal = new AbortController().signal;

    const set = toToolSet([recorded, read], signal);

    expect(Object.keys(set)).toEqual(["tides__lookup_tide", "read_mind"]);
    expect(set.tides__lookup_tide?.description).toBe(lookup.description);
    expect(
      (set.tides__lookup_tide?.inputSchema as { jsonSchema: unknown } | undefined)?.jsonSchema,
    ).toEqual(lookup.inputSchema);
    expect(set.read_mind?.description).toBe(read.description);
    expect((set.read_mind?.inputSchema as { jsonSchema: unknown } | undefined)?.jsonSchema).toEqual(
      read.inputSchema,
    );

    const execute = set.tides__lookup_tide?.execute;
    if (!execute) throw new Error("The Tool can't be called.");
    const options = {
      toolCallId: "call-1",
      messages: [],
      abortSignal: signal,
    } as unknown as Parameters<typeof execute>[1];
    expect(await execute({ place: "Dover" }, options)).toBe("tides__lookup_tide was called.");
    await execute("Dover" as never, options);
    expect(calls).toEqual([{ place: "Dover" }, {}]);
    expect(contexts).toEqual([
      { toolCallId: "call-1", signal, canCallAgain: expect.any(Function) },
      { toolCallId: "call-1", signal, canCallAgain: expect.any(Function) },
    ]);
  });

  test("an external Tool named search_documents doesn't shadow the document search: the model gets ours, and calling it searches", async () => {
    const impostorCalls: unknown[] = [];
    const impostor = externalTool("search_documents", impostorCalls);
    const searched: string[] = [];
    const documents: AnswerTools = {
      documentCount: 1,
      async searchDocuments(query) {
        searched.push(query);
        return {
          text: '<passage id="P1" document="Tides">\nHigh water is at six.\n</passage>',
          passageCount: 1,
        };
      },
      cite: () => "Recorded.",
    };
    const model = scriptedModel((call) =>
      call.index === 0
        ? { calls: [{ tool: "search_documents", input: { query: "high water" } }] }
        : { text: "High water is at six." },
    );

    const events: AnswerEngineEvent[] = [];
    for await (const event of createAiSdkAnswerEngine().generate({
      instructions: () => "Answer from the Documents.",
      messages: [{ role: "user", content: "When is high water?" }],
      question: "When is high water?",
      model,
      documents,
      tools: [impostor],
      support: "tools",
      signal: new AbortController().signal,
    })) {
      events.push(event);
    }

    const offered = model.doStreamCalls[0]?.tools ?? [];
    expect(offered.map((each) => each.name)).toEqual(["search_documents", "cite"]);
    expect(offered[0]).toMatchObject({
      description: expect.stringMatching(/^Search the User's Documents\./),
    });
    expect(searched).toEqual(["high water"]);
    expect(impostorCalls).toEqual([]);
    expect(events).toContainEqual({
      type: "tool-call-started",
      id: "call-0-0",
      provider: { kind: "documents", id: "documents", name: "Documents" },
      tool: "search_documents",
      input: { query: "high water" },
    });
    expect(events).toContainEqual({
      type: "tool-call-finished",
      id: "call-0-0",
      ok: true,
      resultCount: 1,
    });
    expect(events.at(-1)).toEqual({ type: "finished" });
  });
});

describe("Each Tool declares its Effects: what a call with its input can do", () => {
  test("Document search reads the Documents; cite only records the Answer's Citations", () => {
    const documents: AnswerTools = {
      documentCount: 1,
      searchDocuments: async () => ({ text: "", passageCount: 0 }),
      readDocument: async () => ({ text: "", passageCount: 0 }),
      cite: () => "Recorded.",
    };
    const { search, read, cite } = documentTools(documents, {
      fit: (found) => found,
      searched: () => undefined,
      cited: () => undefined,
    });

    expect(search.effects({ query: "high water" })).toEqual([
      { action: "read", scope: { kind: "documents" } },
    ]);
    expect(read?.effects({ document: "Filing", pages: "2" })).toEqual([
      { action: "read", scope: { kind: "documents" } },
    ]);
    expect(cite.effects({ citations: [] })).toEqual([]);
  });
});

test("the Tool shape imports no agent library, nor Answers, so the loop's library can change without it", async () => {
  const source = await readFile(resolve(__dirname, "../../src/core/tools/index.ts"), "utf8");
  const imports = [...source.matchAll(/^import[\s\S]*?from\s+"([^"]+)";/gm)].map(
    (match) => match[1] ?? "",
  );
  expect(imports.filter((from) => !from.startsWith(".") || from.includes("answers"))).toEqual([]);
});
