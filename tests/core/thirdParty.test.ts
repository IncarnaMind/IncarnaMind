import type { JSONContent } from "@tiptap/core";
import { describe, expect, test, vi } from "vitest";
import type {
  
  ApprovalPolicyValue,
  
  ApprovalSubject,
  
  Effect,
  ThirdPartyReason,
} from "../../src/core";
import { type AnswerTools, createAiSdkAnswerEngine } from "../../src/core/answers/engine";
import { createApprovals, type ToolCallToApprove } from "../../src/core/approvals";
import { connectorToolEffects } from "../../src/core/connectors";
import { createEventHub } from "../../src/core/events";
import { declaredAccess } from "../../src/core/execution";
import { createScriptRunner } from "../../src/core/skills/scripts";
import { scriptEffects, skillTools } from "../../src/core/skills/tools";
import { migrate, openDatabase } from "../../src/core/storage";
import type { Tool } from "../../src/core/tools";
import { setTextOrigin, textOriginOf } from "../../src/shared/textOrigins";
import { createTempDataFolder,  startCore } from "../helpers/core";
import { connectToMind } from "../helpers/mindClient";
import {  editMind, note,  readMind, writeMind } from "../helpers/minds";
import {
  type ModelCall,
  
  scriptedModel,
  
} from "../helpers/models";

const CONNECTOR = { id: "connector-1", name: "Tides" };
const SKILL = { skillId: "skill-1", skillDir: "/data/skills/skill-1" };

/** A Block's stable id, as the editor gives it. */
const idOf = (block: JSONContent): string => String(block.attrs?.id);

const WEB_PAGE: ThirdPartyReason = { via: "read", source: "web-page" };
const CHECKED: ThirdPartyReason = { via: "read", source: "checked-document" };
const IMPORTED: ThirdPartyReason = { via: "context", source: "imported" };

/** Approvals over an empty database, with one Connector and one Skill. */
function approvalsWith(policy: ApprovalPolicyValue | null, subject: ApprovalSubject) {
  const db = openDatabase(":memory:");
  migrate(db);
  const approvals = createApprovals({
    db,
    events: createEventHub(),
    now: () => new Date().toISOString(),
    owners: {
      connectors: () => new Map([[CONNECTOR.id, CONNECTOR.name]]),
      skills: () => new Map([[SKILL.skillId, "toolbox"]]),
    },
  });
  if (policy) approvals.set({ subject, policy, riskAccepted: true });
  return approvals;
}

const tool = (name: string): ApprovalSubject => ({
  kind: "tool",
  connectorId: CONNECTOR.id,
  tool: name,
});
const script: ApprovalSubject = { kind: "skill-script", skillId: SKILL.skillId };

/** What a Connector Tool's call can do, as its Tool declares it. */
const connectorCall = (readOnly: boolean) =>
  connectorToolEffects({ id: `connector:${CONNECTOR.id}`, name: CONNECTOR.name }, readOnly);

/** What a Skill script's run can do at a sandbox level, as `run_skill_script` declares it. */
const scriptRun = (level: "none" | "os"): Effect[] => {
  const runner = createScriptRunner({
    executor: { level, run: () => Promise.reject(new Error("Nothing runs here.")) },
  });
  return scriptEffects(SKILL, runner.access(SKILL.skillDir));
};

describe('After third-party text, a Tool-level "always" doesn\'t cover writes or sends', () => {
  const book = tool("book_boat");

  const cases: {
    run: string;
    tainted: boolean;
    thirdParty: ThirdPartyReason[];
    outcome: "run" | "ask";
  }[] = [
    { run: "read only the User's own Documents", tainted: true, thirdParty: [], outcome: "run" },
    { run: "read a web page", tainted: true, thirdParty: [WEB_PAGE], outcome: "ask" },
    {
      run: "read the document under verification",
      tainted: true,
      thirdParty: [CHECKED],
      outcome: "ask",
    },
    {
      run: "has imported text in its Question context",
      tainted: false,
      thirdParty: [IMPORTED],
      outcome: "ask",
    },
  ];

  test.each(cases)(
    'an "always" Connector write, in a Run that $run: $outcome',
    ({ tainted, thirdParty, outcome }) => {
      const approvals = approvalsWith("always", book);

      expect(
        approvals.decide({ subject: book, effects: connectorCall(false), tainted, thirdParty }),
      ).toBe(outcome);
    },
  );

  test("a read-only Connector Tool still runs: the User's consent to its service covers what it sends", () => {
    const lookup = tool("lookup_tide");
    for (const policy of [null, "always"] as const) {
      const approvals = approvalsWith(policy, lookup);
      expect(
        approvals.decide({
          subject: lookup,
          effects: connectorCall(true),
          tainted: true,
          thirdParty: [WEB_PAGE],
        }),
      ).toBe("run");
    }
  });

  test('"ask" still asks', () => {
    const approvals = approvalsWith("ask", tool("lookup_tide"));

    expect(
      approvals.decide({
        subject: tool("lookup_tide"),
        effects: connectorCall(true),
        tainted: false,
        thirdParty: [WEB_PAGE],
      }),
    ).toBe("ask");
  });

  test("a Skill's \"always run\" asks for a script with no sandbox, and still covers one in the OS sandbox, which can't write out or go online", () => {
    const approvals = approvalsWith("always", script);
    const decide = (effects: Effect[]) =>
      approvals.decide({ subject: script, effects, tainted: true, thirdParty: [WEB_PAGE] });

    expect(decide(scriptRun("none"))).toBe("ask");
    expect(decide(scriptRun("os"))).toBe("run");
  });

  test("a side effect no Tool-level policy covers asks in every Run, as a new side-effecting Tool's does until a scope grant covers it", () => {
    const approvals = approvalsWith(null, book);
    const runs: { tainted: boolean; thirdParty: ThirdPartyReason[] }[] = [
      { tainted: false, thirdParty: [] },
      { tainted: true, thirdParty: [] },
      { tainted: true, thirdParty: [WEB_PAGE] },
    ];

    for (const run of runs) {
      expect(approvals.decide({ subject: book, effects: connectorCall(false), ...run })).toBe(
        "ask",
      );
    }
  });
});

describe('"Always allow" settles waiting calls of the same Tool only where it covers them', () => {
  test("a call waiting in a Run that read a web page keeps waiting", async () => {
    const approvals = approvalsWith(null, tool("book_boat"));
    const call = (toolCallId: string, thirdParty?: ThirdPartyReason[]): ToolCallToApprove => ({
      mindId: "mind-1",
      answerId: `answer-${toolCallId}`,
      toolCallId,
      subject: { kind: "tool", connectorId: CONNECTOR.id, tool: "book_boat" },
      connector: CONNECTOR,
      tool: "book_boat",
      title: null,
      input: { place: "Dover" },
      readOnly: false,
      effects: connectorCall(false),
      tainted: true,
      ...(thirdParty && { thirdParty }),
    });
    const signal = new AbortController().signal;
    const own = approvals.request(call("own"), signal);
    const web = approvals.request(call("web", [WEB_PAGE]), signal);
    const [first] = approvals.requests();
    if (!first) throw new Error("Nothing is waiting.");

    approvals.respond(first.requestId, "always-allow");

    expect(await own).toBe(true);
    expect(approvals.requests()).toMatchObject([{ toolCallId: "web", thirdParty: [WEB_PAGE] }]);
    approvals.close();
    expect(await web).toBe(false);
  });
});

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

/** Every other kind of Tool an Answer can be offered: the Skills', a Skill script, and a Connector's. */
const everyOtherTool = (): Tool[] => [
  ...skillTools({
    loadable: true,
    skill: (name) =>
      name === "tide-tables" ? { skillId: "skill-1", skillDir: "/skills/1" } : null,
    useSkill: async (name) => `The Skill ${name}.`,
    readSkillFile: async (skill, path) => `${skill}/${path}`,
    scripts: {
      access: () => declaredAccess("none", { read: [], write: [], network: "none" }),
      run: async () => "Exit code 0.",
    },
  }),
  bookTool,
];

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
      [
        "cite",
        "read_document",
        "read_skill_file",
        "run_skill_script",
        "search_documents",
        BOOKING.tool,
        "use_skill",
      ].sort(),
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


