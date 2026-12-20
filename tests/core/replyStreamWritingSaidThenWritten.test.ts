/**
 * Core integration tests for #4392 (box 6 of comment 7748474304):
 * Words said before `start_writing` belong to the reply and stay there; words after
 * `start_writing` are the writing and land in the Note once. A sentence appearing in both stays
 * once in the reply and lands once in the Note — never twice in the Note and never lost from the
 * reply.
 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import type { Core } from "../../src/core";
import type { OwnAiRunner } from "../../src/core/adapters";
import { ALL_SHARED_ID, type NoteRequestStart, type NoteTurnEvent } from "../../src/core/api";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { createSourceFolder } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, readMind, writeMind } from "../helpers/minds";

interface Agent {
  callTool(params: { name: string; arguments: Record<string, unknown> }): Promise<unknown>;
  close?(): Promise<void>;
}

type RunRequest = Parameters<OwnAiRunner["run"]>[0];
type RunEnd = Awaited<ReturnType<OwnAiRunner["run"]>>;

const structured = <T>(result: unknown): T => {
  const { isError, structuredContent, content } = result as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: { text?: string }[];
  };
  expect(isError ?? false, content?.[0]?.text).toBe(false);
  return structuredContent as T;
};

async function readNoteTextblocks(core: Core, mindId: string): Promise<string[]> {
  const client = await connectToMind(core, mindId);
  await client.settled();
  const blocks: string[] = [];
  readMind(client).descendants((node) => {
    if (node.isTextblock) {
      blocks.push(node.textContent);
      return false;
    }
    return true;
  });
  client.doc.destroy();
  return blocks;
}

async function setupEnv(act: (agent: Agent, request: RunRequest) => Promise<RunEnd>) {
  await buildAgentShim();
  const conversationsDir = await createSourceFolder();
  const folderFor = async (key: string) => {
    const dir = join(conversationsDir, key);
    await mkdir(dir, { recursive: true });
    return dir;
  };
  const adapter: OwnAiRunner = {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    choosesModes: (client) => client === "claude-code",
    folder: folderFor,
    purge: async () => true,
    async run(request) {
      request.started?.();
      const agent = (await connectLegacyAgent(request.server)) as unknown as Agent;
      try {
        return await act(agent, request);
      } finally {
        await agent.close?.();
      }
    },
  };
  const store = createConversationFilesStore({
    folderOf: folderFor,
    conversationsRoot: () => conversationsDir,
  });
  const { core } = await startAgentsCore(
    checkingModel({}, []),
    {
      ownAi: adapter,
      conversationFiles: true,
      conversationFilesStore: store,
    },
    { modelSetUp: false },
  );
  onTestFinished(async () => {
    await core.close();
  });

  const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
  await core.setAgentsEnabled(true);
  const connected = await core.connectAgent({
    name: "Antigravity",
    client: "antigravity",
    folderIds: [ALL_SHARED_ID],
    propose: true,
  });
  core.on("consent.requested", (req) => {
    void core.respondToConsent(req.requestId, true);
  });
  const turns: NoteTurnEvent[] = [];
  core.on("agents.noteTurn", (event) => turns.push(event));

  const waitEnd = (start: NoteRequestStart, timeoutMs = 15_000): Promise<NoteTurnEvent> => {
    if (start.kind !== "started" && start.kind !== "sent") {
      throw new Error(`Expected started/sent, got ${start.kind}`);
    }
    const { turnId } = start;
    const existing = turns.find(
      (each) =>
        each.turnId === turnId &&
        (each.state === "landed" || each.state === "failed" || each.state === "stopped"),
    );
    if (existing) return Promise.resolve(existing);
    return new Promise<NoteTurnEvent>((resolve, reject) => {
      const timer = setTimeout(() => {
        off();
        reject(new Error(`Timed out waiting for turn ${turnId}`));
      }, timeoutMs);
      const off = core.on("agents.noteTurn", (event) => {
        if (
          event.turnId === turnId &&
          (event.state === "landed" || event.state === "failed" || event.state === "stopped")
        ) {
          clearTimeout(timer);
          off();
          resolve(event);
        }
      });
    });
  };

  return { core, folder, pairing: connected.pairing, waitEnd };
}

const WRITING = "## Findings\n\nFerries carried 212,000 passengers.";
const WRITTEN_BLOCKS = ["Opening line.", "Findings", "Ferries carried 212,000 passengers."];
const CLOSING = "Let me know if you want a breakdown by month.";
const LAST_PART = "Cargo rose 4% on the year.";

interface Case {
  name: string;
  preSaid: readonly { text: string; partId?: string }[];
  writingSaid: readonly { text: string; partId?: string }[];
  toolAfter?: boolean;
  postSaid?: readonly string[];
  finalReply: string;
  expectedReply: string;
  expectedNoteBlocks: readonly string[];
}

const cases: readonly Case[] = [
  {
    name: "1. said then written identically, no Tool call after (joined end.reply)",
    preSaid: [{ text: "The harbour is open." }],
    writingSaid: [{ text: "The harbour is open." }],
    finalReply: "The harbour is open.\n\nThe harbour is open.",
    expectedReply: "The harbour is open.",
    expectedNoteBlocks: ["Opening line.", "The harbour is open."],
  },
  {
    name: "2. said then written identically, no Tool call after (last-part end.reply)",
    preSaid: [{ text: "The harbour is open." }],
    writingSaid: [{ text: "The harbour is open." }],
    finalReply: "The harbour is open.",
    expectedReply: "The harbour is open.",
    expectedNoteBlocks: ["Opening line.", "The harbour is open."],
  },
  {
    name: "3. said, then written with one word changed (no Tool call after)",
    preSaid: [{ text: "The harbour is open." }],
    writingSaid: [{ text: "The harbour is closed." }],
    finalReply: "The harbour is open.\n\nThe harbour is closed.",
    expectedReply: "The harbour is open.",
    expectedNoteBlocks: ["Opening line.", "The harbour is closed."],
  },
  {
    name: "4. said, then written as a strict prefix of pre-writing prose (no Tool call after)",
    preSaid: [{ text: "The harbour is open today." }],
    writingSaid: [{ text: "The harbour is open" }],
    finalReply: "The harbour is open today.\n\nThe harbour is open",
    expectedReply: "The harbour is open today.",
    expectedNoteBlocks: ["Opening line.", "The harbour is open"],
  },
  {
    name: "5. said twice (distinct partIds), then written identically (no Tool call after)",
    preSaid: [
      { text: "The harbour is open.", partId: "p1" },
      { text: "The harbour is open.", partId: "p2" },
    ],
    writingSaid: [{ text: "The harbour is open.", partId: "w1" }],
    finalReply: "The harbour is open.\n\nThe harbour is open.\n\nThe harbour is open.",
    expectedReply: "The harbour is open.\n\nThe harbour is open.",
    expectedNoteBlocks: ["Opening line.", "The harbour is open."],
  },
  {
    name: "6. said twice (no partIds), then written identically (no Tool call after)",
    preSaid: [{ text: "The harbour is open." }, { text: "The harbour is open." }],
    writingSaid: [{ text: "The harbour is open." }],
    finalReply: "The harbour is open.\n\nThe harbour is open.\n\nThe harbour is open.",
    expectedReply: "The harbour is open.\n\nThe harbour is open.",
    expectedNoteBlocks: ["Opening line.", "The harbour is open."],
  },
  {
    name: "7. written then said again after a Tool call",
    preSaid: [],
    writingSaid: [{ text: "The harbour is open." }],
    toolAfter: true,
    postSaid: ["The harbour is open."],
    finalReply: "The harbour is open.\n\nThe harbour is open.",
    expectedReply: "The harbour is open.",
    expectedNoteBlocks: ["Opening line.", "The harbour is open."],
  },
  {
    name: "8. said then written identically WITH a Tool call after",
    preSaid: [{ text: "The harbour is open." }],
    writingSaid: [{ text: "The harbour is open." }],
    toolAfter: true,
    postSaid: ["Done."],
    finalReply: "The harbour is open.\n\nThe harbour is open.\n\nDone.",
    expectedReply: "The harbour is open.\n\nDone.",
    expectedNoteBlocks: ["Opening line.", "The harbour is open."],
  },
  {
    name: "9. Chinese without spaces, said then written identically (no Tool call after)",
    preSaid: [{ text: "渡轮全年运送了乘客。" }],
    writingSaid: [{ text: "渡轮全年运送了乘客。" }],
    finalReply: "渡轮全年运送了乘客。渡轮全年运送了乘客。",
    expectedReply: "渡轮全年运送了乘客。",
    expectedNoteBlocks: ["Opening line.", "渡轮全年运送了乘客。"],
  },
  {
    name: "10. heading said then written identically (no Tool call after)",
    preSaid: [{ text: "## Harbour summary" }],
    writingSaid: [{ text: "## Harbour summary" }],
    finalReply: "## Harbour summary\n\n## Harbour summary",
    expectedReply: "## Harbour summary",
    expectedNoteBlocks: ["Opening line.", "Harbour summary"],
  },
  {
    name: "11. genuine unstreamed tail after pre-writing prose still lands once",
    preSaid: [{ text: "The harbour is open." }],
    writingSaid: [{ text: "The harbour is open" }],
    finalReply: "The harbour is open.\n\nThe harbour is open all winter.",
    expectedReply: "The harbour is open.",
    expectedNoteBlocks: ["Opening line.", "The harbour is open all winter."],
  },
  {
    name: "12. joined reply, a paragraph after the streamed writing: closing words or the writing's last part, kept in both (EN)",
    preSaid: [{ text: "Checked the harbour log." }],
    writingSaid: [{ text: WRITING }],
    finalReply: `Checked the harbour log.\n\n${WRITING}\n\n${CLOSING}`,
    expectedReply: `Checked the harbour log.\n\n${CLOSING}`,
    expectedNoteBlocks: [...WRITTEN_BLOCKS, CLOSING],
  },
  {
    name: "13. joined reply, a paragraph after the streamed writing: closing words or the writing's last part, kept in both (zh-CN)",
    preSaid: [{ text: "已查看港口日志。" }],
    writingSaid: [{ text: "## 调查结果\n\n渡轮运送了21.2万名乘客。" }],
    finalReply:
      "已查看港口日志。\n\n## 调查结果\n\n渡轮运送了21.2万名乘客。\n\n如需按月细分请告诉我。",
    expectedReply: "已查看港口日志。\n\n如需按月细分请告诉我。",
    expectedNoteBlocks: [
      "Opening line.",
      "调查结果",
      "渡轮运送了21.2万名乘客。",
      "如需按月细分请告诉我。",
    ],
  },
  {
    name: "14. nothing streamed after start_writing, last-part reply begins with sentence just said (EN)",
    preSaid: [{ text: "The harbour is open all winter." }],
    writingSaid: [],
    finalReply: "The harbour is open all winter. Ferries run every hour.",
    expectedReply: "The harbour is open all winter.",
    expectedNoteBlocks: [
      "Opening line.",
      "The harbour is open all winter. Ferries run every hour.",
    ],
  },
  {
    name: "15. nothing streamed after start_writing, last-part reply begins with sentence just said (zh-CN without spaces)",
    preSaid: [{ text: "港口整个冬季开放。" }],
    writingSaid: [],
    finalReply: "港口整个冬季开放。渡轮每小时一班。",
    expectedReply: "港口整个冬季开放。",
    expectedNoteBlocks: ["Opening line.", "港口整个冬季开放。渡轮每小时一班。"],
  },
  {
    name: "16. nothing said before the writing, a paragraph after it: kept in both",
    preSaid: [],
    writingSaid: [{ text: WRITING }],
    finalReply: `${WRITING}\n\n${CLOSING}`,
    expectedReply: CLOSING,
    expectedNoteBlocks: [...WRITTEN_BLOCKS, CLOSING],
  },
  {
    name: "17. the reply holds only the last part, a paragraph after the writing: kept in both",
    preSaid: [{ text: "Checked the harbour log." }],
    writingSaid: [{ text: WRITING }],
    finalReply: `${WRITING}\n\n${CLOSING}`,
    expectedReply: `Checked the harbour log.\n\n${CLOSING}`,
    expectedNoteBlocks: [...WRITTEN_BLOCKS, CLOSING],
  },
  {
    name: "18. the stream stopped after a paragraph break: what follows is the writing's last part",
    preSaid: [{ text: "Checked the harbour log." }],
    writingSaid: [{ text: `${WRITING}\n\n` }],
    finalReply: `Checked the harbour log.\n\n${WRITING}\n\n${LAST_PART}`,
    expectedReply: "Checked the harbour log.",
    expectedNoteBlocks: [...WRITTEN_BLOCKS, LAST_PART],
  },
  {
    name: "19. the stream stopped at a paragraph end, a further paragraph: kept in both",
    preSaid: [{ text: "Checked the harbour log." }],
    writingSaid: [{ text: WRITING }],
    finalReply: `Checked the harbour log.\n\n${WRITING}\n\n${LAST_PART}`,
    expectedReply: `Checked the harbour log.\n\n${LAST_PART}`,
    expectedNoteBlocks: [...WRITTEN_BLOCKS, LAST_PART],
  },
  {
    name: "20. parts joined with nothing, a paragraph after the writing: the writing's last part",
    preSaid: [{ text: "Checked the harbour log." }],
    writingSaid: [{ text: WRITING }],
    finalReply: `Checked the harbour log.${WRITING}\n\n${LAST_PART}`,
    expectedReply: "Checked the harbour log.",
    expectedNoteBlocks: [...WRITTEN_BLOCKS, LAST_PART],
  },
  {
    name: "21. parts joined with one newline, a paragraph after the writing: the writing's last part",
    preSaid: [{ text: "Checked the harbour log." }],
    writingSaid: [{ text: WRITING }],
    finalReply: `Checked the harbour log.\n${WRITING}\n\n${LAST_PART}`,
    expectedReply: "Checked the harbour log.",
    expectedNoteBlocks: [...WRITTEN_BLOCKS, LAST_PART],
  },
  {
    name: "22. parts joined with nothing, words right after the writing: kept in both (zh-CN)",
    preSaid: [{ text: "已查看港口日志。" }],
    writingSaid: [{ text: "## 调查结果\n\n渡轮运送了21.2万名乘客。" }],
    finalReply: "已查看港口日志。## 调查结果\n\n渡轮运送了21.2万名乘客。如需按月细分请告诉我。",
    expectedReply: "已查看港口日志。如需按月细分请告诉我。",
    expectedNoteBlocks: [
      "Opening line.",
      "调查结果",
      "渡轮运送了21.2万名乘客。如需按月细分请告诉我。",
    ],
  },
  {
    name: "23. parts joined with one newline, words on the next line: kept in both",
    preSaid: [{ text: "Checked the harbour log." }],
    writingSaid: [{ text: WRITING }],
    finalReply: `Checked the harbour log.\n${WRITING}\n${CLOSING}`,
    expectedReply: `Checked the harbour log.\n\n${CLOSING}`,
    // One newline lands as a line break inside the paragraph, which holds no text of its own.
    expectedNoteBlocks: [
      "Opening line.",
      "Findings",
      `Ferries carried 212,000 passengers.${CLOSING}`,
    ],
  },
  {
    name: "24. nothing said before the writing, the stream stopped mid-sentence: the writing's last part",
    preSaid: [],
    writingSaid: [{ text: "The harbour is open" }],
    finalReply: "The harbour is open all winter.",
    expectedReply: "",
    expectedNoteBlocks: ["Opening line.", "The harbour is open all winter."],
  },
  {
    name: "25. nothing said before the writing, the stream stopped inside an open code block",
    preSaid: [],
    writingSaid: [{ text: "~~~text\nJanuary: 12" }],
    finalReply: "~~~text\nJanuary: 12\n\nFebruary: 16\n~~~",
    expectedReply: "",
    expectedNoteBlocks: ["Opening line.", "January: 12\n\nFebruary: 16"],
  },
  {
    name: "26. nothing said before the writing, a paragraph after a closed code block: kept in both",
    preSaid: [],
    writingSaid: [{ text: "~~~text\nJanuary: 12\n~~~" }],
    finalReply: `~~~text\nJanuary: 12\n~~~\n\n${CLOSING}`,
    expectedReply: CLOSING,
    expectedNoteBlocks: ["Opening line.", "January: 12", CLOSING],
  },
];

describe("Same sentence said before start_writing and then written (#4392 box 6)", {
  timeout: 60_000,
}, () => {
  // protects=a sentence said before start_writing stays in the reply and lands once in the Note across all shapes, and words after a streamed writing stand in the reply when they are closing words, in the Note when they are the writing's last part, and in both when the two can't be told apart; fails_when=finalWritingTail lands the writing twice, drops a real last part from the Note, or drops closing words from the reply
  it.each(cases)("$name", async (tc) => {
    const env = await setupEnv(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const read = structured<{ version: string }>(
        await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
      );
      for (const pre of tc.preSaid) {
        request.progress?.({
          kind: "said",
          text: pre.text,
          ...(pre.partId && { partId: pre.partId }),
        });
      }
      structured(
        await agent.callTool({
          name: "start_writing",
          arguments: { mindId, paragraph: "¶1+", version: read.version },
        }),
      );
      for (const w of tc.writingSaid) {
        const text = tc.toolAfter && !w.text.includes("\n") ? `${w.text}\n` : w.text;
        request.progress?.({
          kind: "said",
          text,
          ...(w.partId && { partId: w.partId }),
        });
      }
      if (tc.toolAfter) {
        structured(await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }));
        for (const post of tc.postSaid ?? []) {
          request.progress?.({ kind: "said", text: post });
        }
      }
      return { kind: "finished", reply: tc.finalReply };
    });
    const mind = await env.core.createMind({ title: tc.name, folderId: env.folder.id });
    const client = await connectToMind(env.core, mind.id);
    await writeMind(client, [note("Opening line.")]);
    await client.settled();
    client.doc.destroy();

    const end = await env.waitEnd(
      await env.core.askInNote({
        mindId: mind.id,
        pairingId: env.pairing.id,
        words: "Write a paragraph",
      }),
    );

    expect(end.state).toBe("landed");
    expect(end.problem).toBeNull();
    expect(end.reply).toBe(tc.expectedReply);
    expect(await readNoteTextblocks(env.core, mind.id)).toEqual(tc.expectedNoteBlocks);
  });
});

describe("Writing into another Note and ending in a writing (#4392 box 6)", {
  timeout: 60_000,
}, () => {
  // protects=writing the same sentence said before start_writing into ANOTHER Note (no Tool call after) places it once in the target Note, leaves the host Note unchanged, and keeps it once in the reply; fails_when=target Note receives the sentence twice
  it("lands writing once in another Note when the same sentence was said before start_writing", async () => {
    let targetMindId = "";
    const sentence = "Harbour cargo reached a five-year high.";
    const env = await setupEnv(async (agent, request) => {
      const read = structured<{ version: string }>(
        await agent.callTool({
          name: "read_mind",
          arguments: { mindId: targetMindId, named: true },
        }),
      );
      request.progress?.({ kind: "said", text: sentence });
      structured(
        await agent.callTool({
          name: "start_writing",
          arguments: { mindId: targetMindId, paragraph: "¶1+", version: read.version },
        }),
      );
      request.progress?.({ kind: "said", text: sentence });
      return { kind: "finished", reply: `${sentence}\n\n${sentence}` };
    });

    const hostMind = await env.core.createMind({ title: "Host", folderId: env.folder.id });
    const targetMind = await env.core.createMind({ title: "Other Note", folderId: env.folder.id });
    targetMindId = targetMind.id;

    const hostClient = await connectToMind(env.core, hostMind.id);
    await writeMind(hostClient, [note("Host opening.")]);
    await hostClient.settled();
    hostClient.doc.destroy();

    const targetClient = await connectToMind(env.core, targetMind.id);
    await writeMind(targetClient, [note("Other opening.")]);
    await targetClient.settled();
    targetClient.doc.destroy();

    const end = await env.waitEnd(
      await env.core.askInNote({
        mindId: hostMind.id,
        pairingId: env.pairing.id,
        words: "Write into the other note",
      }),
    );

    expect(end.state).toBe("landed");
    expect(end.problem).toBeNull();
    expect(end.reply).toBe(sentence);
    expect(await readNoteTextblocks(env.core, hostMind.id)).toEqual(["Host opening."]);
    expect(await readNoteTextblocks(env.core, targetMind.id)).toEqual(["Other opening.", sentence]);
  });

  // protects=a request whose last act is a writing with no closing words ends on the change card without any app-composed closing line: the kept reply (live and persisted) holds only words the AI itself said, nothing of ours and nothing of the written text (#4392 comment 7722210372); fails_when=the app composes a closing line, leaks written text into the reply, or omits the change card
  it("ends on the change card with only the AI's own words when a request finishes in a writing", async () => {
    const scenarios = [
      {
        name: "no words before or after writing",
        preSaid: [] as string[],
        written: "First summary paragraph.\n\nSecond summary paragraph.",
        expectedReply: "",
      },
      {
        name: "progress lines before writing, no words after",
        preSaid: ["Reading the remaining interviews.", "Comparing the figures across them."],
        written: "First summary paragraph.\n\nSecond summary paragraph.",
        expectedReply: "Reading the remaining interviews.\n\nComparing the figures across them.",
      },
    ];

    let active = scenarios[0];
    const env = await setupEnv(async (agent, request) => {
      const scenario = active;
      if (!scenario) throw new Error("Missing scenario");
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const read = structured<{ version: string }>(
        await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
      );
      for (const line of scenario.preSaid) {
        request.progress?.({ kind: "said", text: line });
      }
      structured(
        await agent.callTool({
          name: "start_writing",
          arguments: { mindId, paragraph: "¶1+", version: read.version },
        }),
      );
      request.progress?.({ kind: "said", text: scenario.written });
      const finalReply = [...scenario.preSaid, scenario.written].join("\n\n");
      return { kind: "finished", reply: finalReply };
    });

    for (const scenario of scenarios) {
      active = scenario;
      const mind = await env.core.createMind({ title: scenario.name, folderId: env.folder.id });
      const client = await connectToMind(env.core, mind.id);
      await writeMind(client, [note("Opening line.")]);
      await client.settled();
      client.doc.destroy();

      const started = await env.core.askInNote({
        mindId: mind.id,
        pairingId: env.pairing.id,
        words: "Summarise the interviews.",
      });
      const end = await env.waitEnd(started);

      expect(end.state, scenario.name).toBe("landed");
      expect(end.problem, scenario.name).toBeNull();
      expect(end.reply, scenario.name).toBe(scenario.expectedReply);
      expect(end.noteChanges, scenario.name).toEqual([
        expect.objectContaining({
          mindId: mind.id,
          added: 2,
          waiting: 0,
        }),
      ]);
      expect(await readNoteTextblocks(env.core, mind.id), scenario.name).toEqual([
        "Opening line.",
        "First summary paragraph.",
        "Second summary paragraph.",
      ]);

      const conversationId = started.kind === "started" ? started.conversationId : "";
      const storedTurns = await env.core.noteConversation(conversationId);
      const storedTurn = storedTurns.find((each) => each.id === end.turnId);
      expect(storedTurn?.reply, scenario.name).toBe(scenario.expectedReply);
      expect(storedTurn?.noteChanges, scenario.name).toEqual([
        expect.objectContaining({
          mindId: mind.id,
          added: 2,
          waiting: 0,
        }),
      ]);
    }
  });
});
