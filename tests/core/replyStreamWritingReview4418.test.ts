/**
 * Core tests for the three follow-ups from the review of #4418 (Part of #4392):
 * 1. Clean landing with no Tool call never repeats what went into the Note in the reply (all 8
 *    review shapes, plus pre-writing prose and post-Tool reply preservation).
 * 2. Bounded pre-Tool-call wait (`beforeMcpToolCall` / `finishActiveFor`) using fake timers:
 *    settles in time, held past the 8 s limit for offered/withheld/unknown Tools, and Stop during
 *    the wait.
 * 3. Exact continuation check in `replyWritingText.ts` + `partId` from `createStreamedPart`:
 *    65-char / 66-char edge-matching reviewer case lands as two separate parts, true continuation
 *    appends only its tail, and per-snapshot work stays flat (0 prefix comparisons) at 30,000 chars.
 */

import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { Core } from "../../src/core";
import type { OwnAiClient, OwnAiRunner } from "../../src/core/adapters";
import { LANDING_DRAIN_MS } from "../../src/core/agents/replyWriting";
import { createActiveReplyWriting, nextWritingDelta } from "../../src/core/agents/replyWritingText";
import { emptyReplyWritingState, type ReplySegment } from "../../src/core/agents/replyWritingTypes";
import {
  ALL_SHARED_ID,
  type NoteDraftEvent,
  type NoteRequestStart,
  type NoteTurnEvent,
} from "../../src/core/api";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { createStreamedPart } from "../../src/main/streamedPartText";
import { translate } from "../../src/shared/i18n";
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

const refusal = (result: unknown): string => {
  const { isError, content } = result as { isError?: boolean; content?: { text?: string }[] };
  expect(isError).toBe(true);
  return content?.[0]?.text ?? "";
};

const gate = () => {
  let reach = () => {};
  let release = () => {};
  const at = new Promise<void>((resolve) => {
    reach = resolve;
  });
  const shut = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { at, shut, reached: () => reach(), open: () => release() };
};

const nextImmediate = () => new Promise<void>((resolve) => setImmediate(resolve));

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

async function setupEnv(
  act: (agent: Agent, request: RunRequest) => Promise<RunEnd>,
  options: {
    client?: OwnAiClient;
    propose?: boolean;
    beforeCall?: (tool: string, summary: string) => Promise<void> | void;
  } = {},
) {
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
      ...(options.beforeCall && { agents: { beforeCall: options.beforeCall } }),
    },
    { modelSetUp: false },
  );
  onTestFinished(async () => {
    await core.close();
  });

  const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
  await core.setAgentsEnabled(true);
  const client = options.client ?? "antigravity";
  const connected = await core.connectAgent({
    name: client === "claude-code" ? "Claude Code" : "Antigravity",
    client,
    folderIds: [ALL_SHARED_ID],
    propose: options.propose ?? true,
  });
  core.on("consent.requested", (req) => {
    void core.respondToConsent(req.requestId, true);
  });
  const drafts: NoteDraftEvent[] = [];
  const turns: NoteTurnEvent[] = [];
  core.on("agents.noteDraft", (event) => drafts.push(event));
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

  return { core: core as Core, folder, pairing: connected.pairing, drafts, turns, waitEnd };
}

describe("Follow-ups from the review of #4418 (Part of #4392)", { timeout: 60_000 }, () => {
  // protects=Item 1 (#4392): on a clean landing with no Tool call after start_writing, all eight review shapes land once in the Note and never repeat in the reply, while pre-writing prose stays in the reply and post-Tool words stay in the reply; fails_when=closing parts repeat in end.reply or pre-writing prose is dropped
  it("Item 1: clean landing with no Tool call puts writing and closing once in the Note without repeating in the reply across all eight shapes", async () => {
    const pre = "Words before the writing.";
    const writing = "Writing paragraph for the note.";
    const cases: {
      name: string;
      closings: string[];
      expectedNoteClosing: string[];
      forbiddenInReply: string[];
    }[] = [
      {
        name: "done",
        closings: ["Done."],
        expectedNoteClosing: ["Done."],
        forbiddenInReply: ["Done."],
      },
      {
        name: "long",
        closings: [
          "I placed the paragraph under the opening line and kept your own lines exactly as they were, so nothing else in the note changed.",
        ],
        expectedNoteClosing: [
          "I placed the paragraph under the opening line and kept your own lines exactly as they were, so nothing else in the note changed.",
        ],
        forbiddenInReply: ["I placed the paragraph"],
      },
      {
        name: "zh",
        closings: ["我已经把这一段写进笔记了，并核对了数字。"],
        expectedNoteClosing: ["我已经把这一段写进笔记了，并核对了数字。"],
        forbiddenInReply: ["我已经把这一段写进笔记了"],
      },
      {
        name: "cite",
        closings: ["See the figure [:1.ab] for details."],
        expectedNoteClosing: ["See the figure for details."],
        forbiddenInReply: ["See the figure", "[:1.ab]"],
      },
      {
        name: "list",
        closings: ["- first point\n- second point"],
        expectedNoteClosing: ["first point", "second point"],
        forbiddenInReply: ["first point", "second point"],
      },
      {
        name: "splitGrow",
        closings: ["Closing part one", "Closing part one and part two."],
        expectedNoteClosing: ["Closing part one and part two."],
        forbiddenInReply: ["Closing part one", "part two"],
      },
      {
        name: "splitParts",
        closings: ["Part A of the closing.", "Part B of the closing."],
        expectedNoteClosing: ["Part A of the closing.", "Part B of the closing."],
        forbiddenInReply: ["Part A of the closing.", "Part B of the closing."],
      },
      {
        name: "substantive",
        closings: [
          "The analysis shows ferries carried 212,000 passengers, up 14% on last year, mostly on the Berth 4 route.",
        ],
        expectedNoteClosing: [
          "The analysis shows ferries carried 212,000 passengers, up 14% on last year, mostly on the Berth 4 route.",
        ],
        forbiddenInReply: ["The analysis shows ferries carried 212,000 passengers"],
      },
    ];

    let activeCase = cases[0];
    let includePre = true;
    let callToolBeforeClosing = false;
    const env = await setupEnv(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const read = structured<{ version: string }>(
        await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
      );
      if (includePre) request.progress?.({ kind: "said", text: pre });
      structured(
        await agent.callTool({
          name: "start_writing",
          arguments: { mindId, paragraph: "¶1+", version: read.version },
        }),
      );
      request.progress?.({ kind: "said", text: callToolBeforeClosing ? `${writing}\n` : writing });
      if (callToolBeforeClosing) {
        structured(await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }));
      }
      const parts = activeCase?.closings ?? [];
      for (const part of parts) {
        request.progress?.({ kind: "said", text: part });
      }
      return { kind: "finished", reply: parts.at(-1) ?? "" };
    });

    for (const tc of cases) {
      activeCase = tc;
      includePre = true;
      callToolBeforeClosing = false;
      const mind = await env.core.createMind({
        title: `Item1-${tc.name}`,
        folderId: env.folder.id,
      });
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

      expect(end.state, tc.name).toBe("landed");
      expect(end.problem, tc.name).toBeNull();
      expect(end.applied.length, tc.name).toBeGreaterThan(0);
      expect(end.reply, tc.name).toBe(pre);
      expect(end.reply, tc.name).not.toContain(writing);
      for (const forbidden of tc.forbiddenInReply) {
        expect(end.reply, tc.name).not.toContain(forbidden);
      }

      const blocks = await readNoteTextblocks(env.core, mind.id);
      expect(blocks, tc.name).toEqual(["Opening line.", writing, ...tc.expectedNoteClosing]);
    }

    // Without pre-writing prose, a clean multi-part landing leaves the reply empty.
    {
      activeCase = cases[0];
      includePre = false;
      callToolBeforeClosing = false;
      const mind = await env.core.createMind({ title: "Item1-no-pre", folderId: env.folder.id });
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
      expect(end.reply).toBe("");
      expect(await readNoteTextblocks(env.core, mind.id)).toEqual([
        "Opening line.",
        writing,
        "Done.",
      ]);
    }

    // With a later Tool call between writing and closing, the closing stays in the reply and not in the Note.
    {
      activeCase = cases[0];
      includePre = true;
      callToolBeforeClosing = true;
      const mind = await env.core.createMind({ title: "Item1-post-tool", folderId: env.folder.id });
      const client = await connectToMind(env.core, mind.id);
      await writeMind(client, [note("Opening line.")]);
      await client.settled();
      client.doc.destroy();

      const end = await env.waitEnd(
        await env.core.askInNote({
          mindId: mind.id,
          pairingId: env.pairing.id,
          words: "Write and check",
        }),
      );
      expect(end.state).toBe("landed");
      expect(end.problem).toBeNull();
      expect(end.reply).toBe(`${pre}\n\nDone.`);
      expect(await readNoteTextblocks(env.core, mind.id)).toEqual(["Opening line.", writing]);
    }
  });

  // protects=Item 2 (#4392): pre-Tool-call wait on pending reply landings is bounded at LANDING_DRAIN_MS and honours Stop; settling in time preserves normal dispatch/refusal, while timeout or Stop refuses without running the Tool and keeps timed-out writing as copy text that cannot land later; fails_when=beforeMcpToolCall waits unboundedly, ignores Stop, runs the Tool after timeout, or lets the held writing land later
  it("Item 2: bounds beforeMcpToolCall wait with fake timers (settles in time; timeout on offered, withheld, and unknown Tools; Stop during wait)", async () => {
    const notice = translate("en", "agents.propose.replyFallbackOther");
    const stoppedMsg = translate("en", "agents.problem.stopped");

    type Scenario = {
      name: string;
      tool: string;
      args: (mindId: string) => Record<string, unknown>;
      mode: "settle-in-time" | "timeout" | "stop";
    };

    const scenarios: Scenario[] = [
      {
        name: "settles in time (offered Tool read_mind)",
        tool: "read_mind",
        args: (mindId) => ({ mindId, named: true }),
        mode: "settle-in-time",
      },
      {
        name: "settles in time (withheld Tool list_minds)",
        tool: "list_minds",
        args: () => ({}),
        mode: "settle-in-time",
      },
      {
        name: "settles in time (unknown Tool)",
        tool: "no_such_tool",
        args: () => ({}),
        mode: "settle-in-time",
      },
      {
        name: "held past 8 s limit (offered Tool read_mind)",
        tool: "read_mind",
        args: (mindId) => ({ mindId, named: true }),
        mode: "timeout",
      },
      {
        name: "held past 8 s limit (withheld Tool list_minds)",
        tool: "list_minds",
        args: () => ({}),
        mode: "timeout",
      },
      {
        name: "held past 8 s limit (unknown Tool)",
        tool: "no_such_tool",
        args: () => ({}),
        mode: "timeout",
      },
      {
        name: "Stop during the wait",
        tool: "read_mind",
        args: (mindId) => ({ mindId, named: true }),
        mode: "stop",
      },
    ];

    for (const sc of scenarios) {
      const readyToCallTool = gate();
      const callToolGo = gate();
      const proposeEntered = gate();
      const releaseLanding = gate();
      const proposeResumed = gate();
      const toolSettledGate = gate();
      const finishAct = gate();
      const dispatchedTools: string[] = [];
      let toolSettled = false;
      let toolResult: unknown;
      let toolError: unknown = null;

      const env = await setupEnv(
        async (agent, request) => {
          const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
          structured(
            await agent.callTool({
              name: "start_writing",
              arguments: { mindId, paragraph: "¶0+" },
            }),
          );
          request.progress?.({ kind: "said", text: "Held paragraph.\n" });
          readyToCallTool.reached();
          await callToolGo.shut;
          try {
            toolResult = await agent.callTool({ name: sc.tool, arguments: sc.args(mindId) });
          } catch (error) {
            toolError = error;
          }
          toolSettled = true;
          toolSettledGate.reached();
          await finishAct.shut;
          return { kind: "finished", reply: "" };
        },
        {
          beforeCall: async (tool) => {
            if (tool === "propose_changes") {
              proposeEntered.reached();
              await releaseLanding.shut;
              proposeResumed.reached();
              return;
            }
            if (tool !== "start_writing") dispatchedTools.push(tool);
          },
        },
      );

      const mind = await env.core.createMind({ title: sc.name, folderId: env.folder.id });
      const start = await env.core.askInNote({
        mindId: mind.id,
        pairingId: env.pairing.id,
        words: "Write note",
      });
      if (start.kind !== "started" && start.kind !== "sent") {
        throw new Error(`Expected started/sent, got ${start.kind}`);
      }

      try {
        await readyToCallTool.at;
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        callToolGo.open();
        await proposeEntered.at;
        await nextImmediate();

        if (sc.mode === "settle-in-time") {
          await vi.advanceTimersByTimeAsync(LANDING_DRAIN_MS - 1);
          expect(toolSettled, sc.name).toBe(false);
          releaseLanding.open();
          await toolSettledGate.at;
          vi.useRealTimers();
          finishAct.open();
          const end = await env.waitEnd(start);
          expect(end.state, sc.name).toBe("landed");
          expect(end.problem, sc.name).toBeNull();
          expect(end.applied.length, sc.name).toBeGreaterThan(0);
          expect(await readNoteTextblocks(env.core, mind.id), sc.name).toEqual(["Held paragraph."]);

          if (sc.tool === "read_mind") {
            expect(toolError, sc.name).toBeNull();
            expect(dispatchedTools, sc.name).toEqual(["read_mind"]);
            const read = structured<{ markdown: string }>(toolResult);
            expect(read.markdown, sc.name).toContain("Held paragraph.");
          } else if (sc.tool === "list_minds") {
            expect(toolError, sc.name).toBeNull();
            expect(dispatchedTools, sc.name).toEqual([]);
            expect(refusal(toolResult), sc.name).toContain("library/");
          } else {
            expect(toolError, sc.name).toBeInstanceOf(Error);
            expect((toolError as Error).message, sc.name).toContain("Tool no_such_tool not found");
          }
        } else if (sc.mode === "timeout") {
          await vi.advanceTimersByTimeAsync(LANDING_DRAIN_MS - 1);
          expect(toolSettled, sc.name).toBe(false);
          await vi.advanceTimersByTimeAsync(1);
          await toolSettledGate.at;
          vi.useRealTimers();

          expect(toolError, sc.name).toBeNull();
          expect(dispatchedTools, sc.name).toEqual([]);
          const msg = refusal(toolResult);
          expect(msg, sc.name).toContain(sc.tool);
          expect(msg, sc.name).toContain("did not run");
          expect(msg, sc.name).toContain("kept in the reply");
          expect(msg, sc.name).toContain("do not write it again");
          expect(msg, sc.name).not.toContain("Try again.");
          expect(msg, sc.name).not.toContain("library/");
          expect(msg, sc.name).not.toContain("not found");

          // Releasing the stuck landing after timeout must NOT write to the Note.
          releaseLanding.open();
          await proposeResumed.at;
          await nextImmediate();
          await nextImmediate();
          finishAct.open();
          const end = await env.waitEnd(start);

          expect(end.state, sc.name).toBe("landed");
          expect(end.problem, sc.name).toBe("writing-in-reply");
          expect(end.applied, sc.name).toEqual([]);
          expect(end.reply, sc.name).toBe(`${notice}\n\nHeld paragraph.`);
          expect(await readNoteTextblocks(env.core, mind.id), sc.name).toEqual([]);
        } else {
          await vi.advanceTimersByTimeAsync(1_000);
          expect(toolSettled, sc.name).toBe(false);
          await env.core.stopInNote(start.conversationId);
          await toolSettledGate.at;
          vi.useRealTimers();

          expect(toolError, sc.name).toBeNull();
          expect(dispatchedTools, sc.name).toEqual([]);
          expect(refusal(toolResult), sc.name).toBe(stoppedMsg);

          // Releasing the stuck landing after Stop must NOT write to the Note.
          releaseLanding.open();
          await proposeResumed.at;
          await nextImmediate();
          await nextImmediate();
          finishAct.open();
          const end = await env.waitEnd(start);

          expect(end.state, sc.name).toBe("stopped");
          expect(end.problem, sc.name).toBeNull();
          expect(end.applied, sc.name).toEqual([]);
          expect(end.reply, sc.name).toBe("Held paragraph.");
          expect(end.reply, sc.name).not.toContain(notice);
          expect(await readNoteTextblocks(env.core, mind.id), sc.name).toEqual([]);
        }
      } finally {
        vi.useRealTimers();
        callToolGo.open();
        releaseLanding.open();
        finishAct.open();
      }
    }
  });

  // protects=Item 3 (#4392): continuation detection never relies on 32-char edges — a 65-char item followed by a 66-char item agreeing at 0..31 and 33..64 but differing at 32 lands as two separate parts (both without and with partId), a true continuation appends only its tail, and streamed delta/partId per-snapshot work stays flat (0 prefix comparisons) across 30,000 chars; fails_when=edge-matching drops the second item's body or per-snapshot comparisons grow with length
  it("Item 3: 65-char and 66-char edge-matching items land as two separate parts, true continuation appends only its tail, and 30,000-char streaming does zero prefix comparisons per chunk", async () => {
    const left32 = "A".repeat(32);
    const right32 = "B".repeat(32);
    const first65 = `${left32}X${right32}`;
    const second66 = `${left32}Y${right32}Z`;
    expect(first65.length).toBe(65);
    expect(second66.length).toBe(66);
    expect(second66.slice(0, 32)).toBe(first65.slice(0, 32));
    expect(second66.slice(33, 65)).toBe(first65.slice(33, 65));
    expect(second66[32]).not.toBe(first65[32]);

    // 3a. No delta, no partId: reviewer's 65-char then 66-char separate item lands as two full paragraphs.
    {
      const env = await setupEnv(async (agent, request) => {
        const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
        structured(
          await agent.callTool({
            name: "start_writing",
            arguments: { mindId, paragraph: "¶0+" },
          }),
        );
        request.progress?.({ kind: "said", text: first65 });
        request.progress?.({ kind: "said", text: second66 });
        return { kind: "finished", reply: second66 };
      });
      const mind = await env.core.createMind({ title: "Edge-no-id", folderId: env.folder.id });
      const end = await env.waitEnd(
        await env.core.askInNote({
          mindId: mind.id,
          pairingId: env.pairing.id,
          words: "Write two items",
        }),
      );
      expect(end.state).toBe("landed");
      expect(end.reply).toBe("");
      expect(await readNoteTextblocks(env.core, mind.id)).toEqual([first65, second66]);
    }

    // 3b. Distinct partIds (Codex item/completed shape): lands as two separate parts even when the second starts with the first.
    {
      const secondPrefixMatch = `${first65} second item.`;
      const env = await setupEnv(async (agent, request) => {
        const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
        structured(
          await agent.callTool({
            name: "start_writing",
            arguments: { mindId, paragraph: "¶0+" },
          }),
        );
        request.progress?.({ kind: "said", text: first65, partId: "item-1" });
        request.progress?.({ kind: "said", text: second66, partId: "item-2" });
        request.progress?.({ kind: "said", text: secondPrefixMatch, partId: "item-3" });
        return { kind: "finished", reply: secondPrefixMatch };
      });
      const mind = await env.core.createMind({ title: "Edge-part-id", folderId: env.folder.id });
      const end = await env.waitEnd(
        await env.core.askInNote({
          mindId: mind.id,
          pairingId: env.pairing.id,
          words: "Write distinct items",
        }),
      );
      expect(end.state).toBe("landed");
      expect(end.reply).toBe("");
      expect(await readNoteTextblocks(env.core, mind.id)).toEqual([
        first65,
        second66,
        secondPrefixMatch,
      ]);
    }

    // 3c. True continuation without delta appends only its tail.
    {
      const firstLine = `${first65}\n\n`;
      const extended = `${firstLine}continued tail.`;
      const env = await setupEnv(async (agent, request) => {
        const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
        structured(
          await agent.callTool({
            name: "start_writing",
            arguments: { mindId, paragraph: "¶0+" },
          }),
        );
        request.progress?.({ kind: "said", text: firstLine });
        request.progress?.({ kind: "said", text: extended });
        return { kind: "finished", reply: extended };
      });
      const mind = await env.core.createMind({ title: "True-cont", folderId: env.folder.id });
      const end = await env.waitEnd(
        await env.core.askInNote({
          mindId: mind.id,
          pairingId: env.pairing.id,
          words: "Write one growing item",
        }),
      );
      expect(end.state).toBe("landed");
      expect(end.reply).toBe("");
      expect(await readNoteTextblocks(env.core, mind.id)).toEqual([first65, "continued tail."]);
      const deltas = env.drafts.filter((d) => d.kind === "delta").map((d) => d.parts[0]?.textDelta);
      expect(deltas).toEqual([firstLine, "continued tail."]);
    }

    // 3d. Flat per-snapshot work on 30,000-character writings (count prefix comparisons, no wall-clock timing)
    //     and switch-off parity for createStreamedPart(false).
    const makeTurn = () => ({
      written: "",
      doing: null,
      activeCalls: [],
      readOnly: false,
      keptYours: false,
      newerVersion: false,
    });
    const measureStartsWith = (length: number) => {
      const unit = "Ferries carried 212,000 passengers across the harbour in May. ";
      const text = `${unit.repeat(Math.ceil(length / unit.length)).slice(0, length - 1)}.`;
      const part = createStreamedPart(true, "item-long");
      const segment: ReplySegment = { kind: "writing", text: "" };
      const entry = createActiveReplyWriting(
        makeTurn(),
        emptyReplyWritingState(),
        {
          callId: "c1",
          mindId: "m1",
          paragraph: "¶0+",
          version: "",
          inputVersion: "",
          land: async () => null,
        },
        segment,
      );
      const spy = vi.spyOn(String.prototype, "startsWith");
      try {
        let chunks = 0;
        for (let i = 0; i < text.length; i += 24) {
          const step = part.append(text.slice(i, i + 24));
          if (!step) continue;
          const delta = nextWritingDelta(entry, step.text, step.delta, step.partId);
          if (delta !== null) entry.chunks.push(delta);
          chunks += 1;
        }
        // A separate 30,001-char part with a new partId also does 0 prefix comparisons.
        const other = `${text.slice(0, 32)}!${text.slice(33)}!`;
        const separateDelta = nextWritingDelta(entry, other, undefined, "item-other");
        expect(separateDelta).toBe(`\n\n${other}`);
        return { calls: spy.mock.calls.length, chunks, joinedLen: entry.chunks.join("").length };
      } finally {
        spy.mockRestore();
      }
    };

    const small = measureStartsWith(7_500);
    const large = measureStartsWith(30_000);
    expect(small.joinedLen).toBe(7_500);
    expect(large.joinedLen).toBe(30_000);
    expect(small.calls).toBe(0);
    expect(large.calls).toBe(0);

    // 3e. Whole message without delta (sent once): count exact prefix comparisons and compared
    //     characters rather than a wall-clock ratio.
    const measureWholeMessage = (length: number) => {
      const unit = "Ferries carried 212,000 passengers across the harbour in May. ";
      const text = `${unit.repeat(Math.ceil(length / unit.length)).slice(0, length - 1)}.`;
      const entry = createActiveReplyWriting(
        makeTurn(),
        emptyReplyWritingState(),
        {
          callId: "c-whole",
          mindId: "m1",
          paragraph: "¶0+",
          version: "",
          inputVersion: "",
          land: async () => null,
        },
        { kind: "writing", text: "" },
      );
      nextWritingDelta(entry, text);
      const spy = vi.spyOn(String.prototype, "startsWith");
      try {
        // Exact repeat (e.g. final assistant / item.completed) exits on equality with 0 startsWith calls.
        expect(nextWritingDelta(entry, text)).toBeNull();
        const afterRepeat = spy.mock.calls.length;
        // One whole message extending the text compares once against the `length`-char prefix.
        const tail = " Final line.";
        expect(nextWritingDelta(entry, `${text}${tail}`)).toBe(tail);
        const comparedChars = spy.mock.calls.reduce(
          (sum, [prefix]) => sum + String(prefix).length,
          0,
        );
        return { afterRepeat, totalCalls: spy.mock.calls.length, comparedChars };
      } finally {
        spy.mockRestore();
      }
    };
    expect(measureWholeMessage(7_500)).toEqual({
      afterRepeat: 0,
      totalCalls: 1,
      comparedChars: 7_500,
    });
    expect(measureWholeMessage(30_000)).toEqual({
      afterRepeat: 0,
      totalCalls: 1,
      comparedChars: 30_000,
    });

    // Switch-off createStreamedPart(false) emits neither delta nor partId.
    const offPart = createStreamedPart(false);
    const off1 = offPart.append("First ");
    const off2 = offPart.append("second.");
    expect(off1).toEqual({ kind: "said", text: "First " });
    expect(off2).toEqual({ kind: "said", text: "First second." });
    expect(Object.keys(off1 ?? {})).toEqual(["kind", "text"]);
    expect(Object.keys(off2 ?? {})).toEqual(["kind", "text"]);
  });
});
