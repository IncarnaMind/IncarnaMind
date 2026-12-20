import type { JSONContent } from "@tiptap/core";
import { describe, expect, test, vi } from "vitest";
import type { Effect, ThirdPartyReason } from "../../src/core";
import { type AnswerTools, createAiSdkAnswerEngine } from "../../src/core/answers/engine";
import type { Tool } from "../../src/core/tools";
import { setTextOrigin, textOriginOf } from "../../src/shared/textOrigins";
import { createTempDataFolder, startCore } from "../helpers/core";
import { connectToMind } from "../helpers/mindClient";
import { editMind, note, readMind, writeMind } from "../helpers/minds";
import { type ModelCall, scriptedModel } from "../helpers/models";

const CONNECTOR = { id: "connector-1", name: "Tides" };

/** A Block's stable id, as the editor gives it. */
const idOf = (block: JSONContent): string => String(block.attrs?.id);

const WEB_PAGE: ThirdPartyReason = { via: "read", source: "web-page" };
const CHECKED: ThirdPartyReason = { via: "read", source: "checked-document" };

/** What an external tool call can do, marked read-only or not. */
const connectorCall = (readOnly: boolean): Effect[] => {
  const scope = {
    kind: "service" as const,
    serviceId: `connector:${CONNECTOR.id}`,
    name: CONNECTOR.name,
  };
  return [
    { action: readOnly ? "read" : "write", scope },
    { action: "network", scope },
  ];
};

const QUESTION = "Book me a boat from Dover.";
const BOOKING = { tool: "tides__book_boat", input: { place: "Dover" } };

describe("A Block's origin survives sync and reload", { timeout: 30_000 }, () => {
  test("set offline while another window edits the Block, it reaches every window and a restart, and the editor reads the Mind as before", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    const mind = await core.createMind({ title: "Lease" });
    const first = await connectToMind(core, mind.id);
    const imported = note("The landlord's draft lease.");
    writeMind(first, [imported]);
    await first.settled();
    const second = await connectToMind(core, mind.id);
    const blockId = idOf(imported);

    first.goOffline();
    setTextOrigin(first.doc, [blockId], "imported");
    editMind(second, (blocks) => [...blocks, note("My own note.")]);
    await second.settled();
    await first.goOnline();

    await vi.waitFor(() => expect(textOriginOf(second.doc, blockId)).toBe("imported"));
    expect(readMind(first).toJSON()).toEqual(readMind(second).toJSON());
    expect(readMind(second).childCount).toBe(2);
    core.close();

    const reopened = startCore(dataDir);
    const third = await connectToMind(reopened, mind.id);
    expect(textOriginOf(third.doc, blockId)).toBe("imported");
    expect(readMind(third).toJSON()).toEqual(readMind(second).toJSON());
  });
});

/** Documents that hold one Document, whose every search finds one Passage. */
const oneDocument = (thirdParty?: "web-page"): AnswerTools => ({
  documentCount: 1,
  searchDocuments: async () => ({
    text: '<passage id="P1" document="Tides">\nHigh water at Dover is at six.\n</passage>',
    passageCount: 1,
    ...(thirdParty && { thirdParty: [thirdParty] }),
  }),
  readDocument: async () => ({ text: "", passageCount: 0 }),
  cite: () => "Recorded.",
});

/** A Connector's Tool that may change something, as the Connectors hand it out. */
const bookTool: Tool = {
  name: BOOKING.tool,
  description: 'From the User\'s Connector "Tides". Book a boat trip.',
  inputSchema: {
    type: "object",
    properties: { place: { type: "string", description: "Where from." } },
    required: ["place"],
  },
  provider: { kind: "connector", id: CONNECTOR.id, name: CONNECTOR.name },
  providerTool: "book_boat",
  effects: () => connectorCall(false),
  untrustedResult: true,
  call: async () => "Booked a boat trip from Dover.",
};

const everyOtherTool = (): Tool[] => [bookTool];

/** Runs the engine with a model that searches, then books, then writes; returns what each model call was offered and what the gate saw. */
async function runEngine(request: {
  toolSet?: "answer" | "check";
  documents: AnswerTools;
  thirdParty?: ThirdPartyReason[];
}) {
  const offered: string[][] = [];
  const model = scriptedModel((call: ModelCall) => {
    offered.push(call.tools);
    if (call.index === 0)
      return { calls: [{ tool: "search_documents", input: { query: "high water" } }] };
    if (call.index === 1 && call.tools.includes(BOOKING.tool)) return { calls: [BOOKING] };
    return { text: "Done." };
  });
  const gated: { tool: string; thirdParty: readonly ThirdPartyReason[] }[] = [];
  const events: string[] = [];
  for await (const event of createAiSdkAnswerEngine().generate({
    instructions: () => "Answer from the Documents.",
    messages: [{ role: "user", content: QUESTION }],
    question: QUESTION,
    model,
    documents: request.documents,
    tools: everyOtherTool(),
    toolSet: request.toolSet,
    thirdParty: request.thirdParty,
    gate: async (tool, call) => {
      gated.push({ tool: tool.name, thirdParty: call.thirdParty });
      return { run: true };
    },
    support: "tools",
    signal: new AbortController().signal,
  })) {
    events.push(event.type);
  }
  expect(events.at(-1)).toBe("finished");
  return { offered, gated, events };
}

describe("Tool sets per Run", () => {
  test("a check Run's Tool set is exactly search and cite, whatever the request brings", async () => {
    const { offered, gated } = await runEngine({ toolSet: "check", documents: oneDocument() });

    expect(offered.length).toBeGreaterThan(0);
    for (const tools of offered) expect([...tools].sort()).toEqual(["cite", "search_documents"]);
    expect(gated.map((each) => each.tool)).toEqual(["search_documents"]);
  });

  test("an ordinary Answer keeps every Tool", async () => {
    const { offered } = await runEngine({ documents: oneDocument() });

    expect([...(offered[0] ?? [])].sort()).toEqual(
      ["cite", "read_document", "search_documents", BOOKING.tool].sort(),
    );
  });
});

describe("The Run tells each gated call why it counts as third-party", () => {
  test("a check Run that reads the document under verification starts third-party; what its search reads adds to it", async () => {
    const { gated, events } = await runEngine({
      documents: oneDocument("web-page"),
      thirdParty: [CHECKED],
    });

    expect(gated).toEqual([
      { tool: "search_documents", thirdParty: [CHECKED] },
      { tool: BOOKING.tool, thirdParty: [CHECKED, WEB_PAGE] },
    ]);
    // The Answer hears of what was read, once, before the search's card finishes.
    expect(events.filter((each) => each === "read-third-party")).toHaveLength(1);
    expect(events.indexOf("read-third-party")).toBeLessThan(events.indexOf("tool-call-finished"));
  });

  test("a Run that read only the User's own Documents tells it nothing", async () => {
    const { gated } = await runEngine({ documents: oneDocument() });

    expect(gated.map((each) => each.thirdParty)).toEqual([[], []]);
  });
});
