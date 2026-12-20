/**
 * Core tests for the follow-ups from the review of #4426 (Part of #4392):
 * 1. Split closing (`splitGrow`) and multi-growth parts (with and without `partId`, single-line
 *    and multi-line, single-part and multi-part): whole closing lands once in the Note and none
 *    of its earlier snapshots remain in `end.reply`.
 * 2. Refusal after a timed-out landing tells the AI the writing was kept in the reply for the
 *    User to copy and not to write it again (EN and zh-CN); an AI that retries the Tool without
 *    rewriting ends with the text once in the reply (`writing-in-reply`) and not in the Note.
 * 3. Stop while a landing is held (during pre-Tool wait or turn-end drain) writes nothing to the
 *    Note and keeps the already-said text in the stopped reply without the "could not place"
 *    notice, using the stopped-reply path (`own_ai_turns` + `NoteTurnEvent`), while Local mode
 *    still discards written text.
 * 5. Words said before `start_writing` stay in the reply in every shape when a later Tool call
 *    runs (last-part reply, joined reply, growing closing, split closing, quiet post-tool, and
 *    Chinese with no whitespace), with switch-off behaviour unchanged.
 */

import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { Core } from "../../src/core";
import type { OwnAiClient, OwnAiRunner } from "../../src/core/adapters";
import { LANDING_DRAIN_MS } from "../../src/core/agents/replyWriting";
import { stripWrittenSegments } from "../../src/core/agents/replyWritingReply";
import type { ReplySegment } from "../../src/core/agents/replyWritingTypes";
import { ALL_SHARED_ID, type NoteRequestStart, type NoteTurnEvent } from "../../src/core/api";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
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
    conversationFiles?: boolean;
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
  const filesOn = options.conversationFiles ?? true;
  const store = createConversationFilesStore({
    folderOf: folderFor,
    conversationsRoot: () => conversationsDir,
  });
  const { core } = await startAgentsCore(
    checkingModel({}, []),
    {
      ownAi: adapter,
      ...(filesOn && { conversationFiles: true, conversationFilesStore: store }),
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

  return { core: core as Core, folder, pairing: connected.pairing, turns, waitEnd };
}

describe("Follow-ups from the review of #4426 (Part of #4392)", { timeout: 60_000 }, () => {
  // protects=Item 1 (#4392): a streamed part that grows any number of times (with or without partId, single-line or multi-line, single-part or multi-part) lands once in the Note and leaves none of its earlier snapshots in end.reply; fails_when=an earlier snapshot of a grown part leaks into end.reply
  it("Item 1: strips every earlier snapshot of a growing closing or writing part with and without partId", async () => {
    const pre = "Words before the writing.";
    const writing = "Writing paragraph for the note.";

    interface GrowCase {
      name: string;
      includeWriting: boolean;
      snapshots: readonly string[];
      withPartId: boolean;
      withDelta: boolean;
      replyMode: "joined-all" | "joined-closings" | "last-part";
      expectedNoteBlocks: readonly string[];
    }

    const cases: GrowCase[] = [
      {
        name: "splitGrow joined-all without partId",
        includeWriting: true,
        snapshots: ["Closing part one", "Closing part one and part two."],
        withPartId: false,
        withDelta: false,
        replyMode: "joined-all",
        expectedNoteBlocks: ["Opening line.", writing, "Closing part one and part two."],
      },
      {
        name: "splitGrow joined-all with partId and delta",
        includeWriting: true,
        snapshots: ["Closing part one", "Closing part one and part two."],
        withPartId: true,
        withDelta: true,
        replyMode: "joined-all",
        expectedNoteBlocks: ["Opening line.", writing, "Closing part one and part two."],
      },
      {
        name: "splitGrow joined-all with partId without delta",
        includeWriting: true,
        snapshots: ["Closing part one", "Closing part one and part two."],
        withPartId: true,
        withDelta: false,
        replyMode: "joined-all",
        expectedNoteBlocks: ["Opening line.", writing, "Closing part one and part two."],
      },
      {
        name: "splitGrow joined-closings without pre or writing in end.reply",
        includeWriting: true,
        snapshots: ["Closing part one", "Closing part one and part two."],
        withPartId: false,
        withDelta: false,
        replyMode: "joined-closings",
        expectedNoteBlocks: ["Opening line.", writing, "Closing part one and part two."],
      },
      {
        name: "four-step growth without partId",
        includeWriting: true,
        snapshots: [
          "Closing",
          "Closing part one",
          "Closing part one and part two",
          "Closing part one and part two, all done.",
        ],
        withPartId: false,
        withDelta: false,
        replyMode: "joined-all",
        expectedNoteBlocks: ["Opening line.", writing, "Closing part one and part two, all done."],
      },
      {
        name: "four-step growth with partId and delta",
        includeWriting: true,
        snapshots: [
          "Closing",
          "Closing part one",
          "Closing part one and part two",
          "Closing part one and part two, all done.",
        ],
        withPartId: true,
        withDelta: true,
        replyMode: "joined-all",
        expectedNoteBlocks: ["Opening line.", writing, "Closing part one and part two, all done."],
      },
      {
        name: "multi-line growth joined-all",
        includeWriting: true,
        snapshots: [
          "First closing line.",
          "First closing line.\n\nSecond closing line.",
          "First closing line.\n\nSecond closing line.\n\nThird closing line.",
        ],
        withPartId: true,
        withDelta: true,
        replyMode: "joined-all",
        expectedNoteBlocks: [
          "Opening line.",
          writing,
          "First closing line.",
          "Second closing line.",
          "Third closing line.",
        ],
      },
      {
        name: "single-part writing growing three times in joined-all",
        includeWriting: false,
        snapshots: [
          "Draft part one",
          "Draft part one and two",
          "Draft part one and two and three.",
        ],
        withPartId: false,
        withDelta: false,
        replyMode: "joined-all",
        expectedNoteBlocks: ["Opening line.", "Draft part one and two and three."],
      },
      {
        name: "splitGrow last-part reply still returns pre-writing prose",
        includeWriting: true,
        snapshots: ["Closing part one", "Closing part one and part two."],
        withPartId: true,
        withDelta: true,
        replyMode: "last-part",
        expectedNoteBlocks: ["Opening line.", writing, "Closing part one and part two."],
      },
    ];

    let activeCase = cases[0];
    const env = await setupEnv(async (agent, request) => {
      const tc = activeCase;
      if (!tc) throw new Error("Missing case");
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const read = structured<{ version: string }>(
        await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
      );
      request.progress?.({ kind: "said", text: pre });
      structured(
        await agent.callTool({
          name: "start_writing",
          arguments: { mindId, paragraph: "¶1+", version: read.version },
        }),
      );
      if (tc.includeWriting) {
        request.progress?.({
          kind: "said",
          text: writing,
          ...(tc.withPartId && { partId: "w1" }),
        });
      }
      let prev = "";
      for (const snap of tc.snapshots) {
        const delta = prev !== "" && snap.startsWith(prev) ? snap.slice(prev.length) : undefined;
        request.progress?.({
          kind: "said",
          text: snap,
          ...(tc.withDelta && delta !== undefined && { delta }),
          ...(tc.withPartId && { partId: "c1" }),
        });
        prev = snap;
      }
      const reply =
        tc.replyMode === "joined-all"
          ? [pre, ...(tc.includeWriting ? [writing] : []), ...tc.snapshots].join("\n\n")
          : tc.replyMode === "joined-closings"
            ? tc.snapshots.join("\n\n")
            : (tc.snapshots.at(-1) ?? "");
      return { kind: "finished", reply };
    });

    for (const tc of cases) {
      activeCase = tc;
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

      expect(end.state, tc.name).toBe("landed");
      expect(end.problem, tc.name).toBeNull();
      expect(end.applied.length, tc.name).toBeGreaterThan(0);
      expect(end.reply, tc.name).toBe(pre);
      expect(await readNoteTextblocks(env.core, mind.id), tc.name).toEqual(tc.expectedNoteBlocks);
    }

    // Direct stripWrittenSegments guard: a multi-line grown part without earlier snapshots in raw
    // strips whole and does not strip a later prose segment that repeats an earlier prefix.
    const multiLineSegments: ReplySegment[] = [
      {
        kind: "writing",
        text: "Line one\nLine two",
        parts: [{ text: "Line one\nLine two", prefixLengths: [8] }],
      },
      { kind: "prose", text: "Line one" },
    ];
    expect(
      stripWrittenSegments("Intro.\n\nLine one\nLine two\n\nLine one", multiLineSegments),
    ).toBe("Intro.\n\nLine one");
  });

  // protects=Item 2 (#4392): timed-out landing refusal tells the AI the writing was kept in the reply for the User to copy and not to write it again (EN and zh-CN), and retrying the Tool without rewriting leaves the text once in the reply (writing-in-reply) and absent from the Note; fails_when=refusal asks the AI to try again or omits the copy-in-reply notice, or retrying the Tool blocks or duplicates the writing
  it("Item 2: timed-out landing refusal tells the AI not to rewrite, and retrying the Tool keeps the text once in the reply and not in the Note", async () => {
    const notice = translate("en", "agents.propose.replyFallbackOther");
    const zhWithTool = translate("zh-CN", "agents.propose.previousWritingTimedOut", {
      tool: "read_mind",
    });
    const zhNoTool = translate("zh-CN", "agents.propose.previousWritingTimedOutNoTool");
    expect(zhWithTool).toContain("保留在回复中");
    expect(zhWithTool).toContain("请勿重新写入");
    expect(zhWithTool).toContain("read_mind");
    expect(zhWithTool).toContain("没有执行");
    expect(zhNoTool).toContain("保留在回复中");
    expect(zhNoTool).toContain("请勿重新写入");

    const readyForFirstCall = gate();
    const firstCallGo = gate();
    const proposeEntered = gate();
    const releaseLanding = gate();
    const proposeResumed = gate();
    const firstCallSettled = gate();
    const retryGo = gate();
    const dispatchedTools: string[] = [];
    let firstRefusalText = "";
    let retryMarkdown = "";

    const env = await setupEnv(
      async (agent, request) => {
        const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
        structured(
          await agent.callTool({
            name: "start_writing",
            arguments: { mindId, paragraph: "¶0+" },
          }),
        );
        request.progress?.({ kind: "said", text: "Held paragraph for the user to copy.\n" });
        readyForFirstCall.reached();
        await firstCallGo.shut;
        firstRefusalText = refusal(
          await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
        );
        firstCallSettled.reached();
        await retryGo.shut;
        // Following the refusal, the AI calls read_mind again without rewriting the text.
        const read = structured<{ markdown: string }>(
          await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
        );
        retryMarkdown = read.markdown;
        const closing = "Checked the note.";
        request.progress?.({ kind: "said", text: closing });
        return { kind: "finished", reply: closing };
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

    const mind = await env.core.createMind({ title: "Timeout retry", folderId: env.folder.id });
    const start = await env.core.askInNote({
      mindId: mind.id,
      pairingId: env.pairing.id,
      words: "Write note then read",
    });

    try {
      await readyForFirstCall.at;
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      firstCallGo.open();
      await proposeEntered.at;
      await nextImmediate();

      await vi.advanceTimersByTimeAsync(LANDING_DRAIN_MS);
      await firstCallSettled.at;
      vi.useRealTimers();

      expect(dispatchedTools).toEqual([]);
      expect(firstRefusalText).toContain("not placed in the note");
      expect(firstRefusalText).toContain("kept in the reply for the User to copy");
      expect(firstRefusalText).toContain("do not write it again");
      expect(firstRefusalText).toContain("read_mind");
      expect(firstRefusalText).toContain("did not run");
      expect(firstRefusalText).not.toContain("Try again.");

      // Retry read_mind while the stuck landing is still held: it must not wait and must succeed.
      retryGo.open();
      const end = await env.waitEnd(start);

      // Releasing the stuck landing later must still never write into the Note.
      releaseLanding.open();
      await proposeResumed.at;
      await nextImmediate();
      await nextImmediate();

      expect(dispatchedTools).toEqual(["read_mind"]);
      expect(retryMarkdown).not.toContain("Held paragraph for the user to copy.");
      expect(end.state).toBe("landed");
      expect(end.problem).toBe("writing-in-reply");
      expect(end.applied).toEqual([]);
      expect(end.reply).toBe(
        `${notice}\n\nHeld paragraph for the user to copy.\n\nChecked the note.`,
      );
      expect(end.reply.split("Held paragraph for the user to copy.").length - 1).toBe(1);
      expect(await readNoteTextblocks(env.core, mind.id)).toEqual([]);
    } finally {
      vi.useRealTimers();
      firstCallGo.open();
      retryGo.open();
      releaseLanding.open();
    }
  });

  // protects=Item 3 (#4392): Stop pressed while a landing is held (during pre-Tool wait with or without pre-writing prose, or during turn-end drain) writes nothing to the Note and keeps the already-said text in the stopped reply without the "could not place" notice via the stopped-reply path, while Local mode still discards written text; fails_when=Stop drops the held writing from the reply, adds the "could not place" notice, or lets the held landing write to the Note
  it("Item 3: Stop while a landing is held keeps already-said text in the stopped reply without a notice, and never writes to the Note", async () => {
    const notice = translate("en", "agents.propose.replyFallbackOther");

    // 3a. Stop during pre-Tool wait with pre-writing prose keeps both pre-writing prose and held writing.
    {
      const proposeEntered = gate();
      const releaseLanding = gate();
      const proposeResumed = gate();
      const toolSettled = gate();
      const finishAct = gate();
      const env = await setupEnv(
        async (agent, request) => {
          const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
          request.progress?.({ kind: "said", text: "Checking the harbour log first." });
          structured(
            await agent.callTool({
              name: "start_writing",
              arguments: { mindId, paragraph: "¶0+" },
            }),
          );
          request.progress?.({ kind: "said", text: "Held paragraph before stop.\n" });
          refusal(await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }));
          toolSettled.reached();
          await finishAct.shut;
          return { kind: "finished", reply: "" };
        },
        {
          beforeCall: async (tool) => {
            if (tool === "propose_changes") {
              proposeEntered.reached();
              await releaseLanding.shut;
              proposeResumed.reached();
            }
          },
        },
      );
      const mind = await env.core.createMind({
        title: "Stop held pre-tool",
        folderId: env.folder.id,
      });
      const start = await env.core.askInNote({
        mindId: mind.id,
        pairingId: env.pairing.id,
        words: "Write and read",
      });
      if (start.kind !== "started") throw new Error(`Expected started, got ${start.kind}`);
      try {
        await proposeEntered.at;
        await env.core.stopInNote(start.conversationId);
        await toolSettled.at;
        releaseLanding.open();
        await proposeResumed.at;
        await nextImmediate();
        finishAct.open();
        const end = await env.waitEnd(start);

        expect(end.state).toBe("stopped");
        expect(end.problem).toBeNull();
        expect(end.applied).toEqual([]);
        expect(end.reply).toBe("Checking the harbour log first.\n\nHeld paragraph before stop.");
        expect(end.reply).not.toContain(notice);
        expect(await readNoteTextblocks(env.core, mind.id)).toEqual([]);
        const stored = await env.core.noteConversation(start.conversationId);
        expect(stored.at(-1)).toMatchObject({
          outcome: "stopped",
          reply: "Checking the harbour log first.\n\nHeld paragraph before stop.",
        });
      } finally {
        releaseLanding.open();
        finishAct.open();
      }
    }

    // 3b. Stop during turn-end drain while landing is held keeps already-said text without notice.
    {
      const proposeEntered = gate();
      const releaseLanding = gate();
      const proposeResumed = gate();
      const env = await setupEnv(
        async (agent, request) => {
          const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
          structured(
            await agent.callTool({
              name: "start_writing",
              arguments: { mindId, paragraph: "¶0+" },
            }),
          );
          request.progress?.({ kind: "said", text: "Held turn-end paragraph." });
          return { kind: "finished", reply: "Held turn-end paragraph." };
        },
        {
          beforeCall: async (tool) => {
            if (tool === "propose_changes") {
              proposeEntered.reached();
              await releaseLanding.shut;
              proposeResumed.reached();
            }
          },
        },
      );
      const mind = await env.core.createMind({
        title: "Stop held turn-end",
        folderId: env.folder.id,
      });
      const start = await env.core.askInNote({
        mindId: mind.id,
        pairingId: env.pairing.id,
        words: "Write note",
      });
      if (start.kind !== "started") throw new Error(`Expected started, got ${start.kind}`);
      try {
        await proposeEntered.at;
        await env.core.stopInNote(start.conversationId);
        const end = await env.waitEnd(start);
        releaseLanding.open();
        await proposeResumed.at;
        await nextImmediate();

        expect(end.state).toBe("stopped");
        expect(end.problem).toBeNull();
        expect(end.applied).toEqual([]);
        expect(end.reply).toBe("Held turn-end paragraph.");
        expect(end.reply).not.toContain(notice);
        expect(await readNoteTextblocks(env.core, mind.id)).toEqual([]);
        const stored = await env.core.noteConversation(start.conversationId);
        expect(stored.at(-1)).toMatchObject({
          outcome: "stopped",
          reply: "Held turn-end paragraph.",
        });
      } finally {
        releaseLanding.open();
      }
    }

    // 3c. Local mode while a landing is held still discards written text and never leaks it.
    {
      const proposeEntered = gate();
      const releaseLanding = gate();
      const proposeResumed = gate();
      const env = await setupEnv(
        async (agent, request) => {
          const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
          structured(
            await agent.callTool({
              name: "start_writing",
              arguments: { mindId, paragraph: "¶0+" },
            }),
          );
          request.progress?.({ kind: "said", text: "Must not leak in Local mode." });
          return { kind: "finished", reply: "Must not leak in Local mode." };
        },
        {
          beforeCall: async (tool) => {
            if (tool === "propose_changes") {
              proposeEntered.reached();
              await releaseLanding.shut;
              proposeResumed.reached();
            }
          },
        },
      );
      const mind = await env.core.createMind({
        title: "Local mode held",
        folderId: env.folder.id,
      });
      const start = await env.core.askInNote({
        mindId: mind.id,
        pairingId: env.pairing.id,
        words: "Write note",
      });
      try {
        await proposeEntered.at;
        await env.core.setLocalOnly(true);
        const end = await env.waitEnd(start);
        releaseLanding.open();
        await proposeResumed.at;
        await nextImmediate();

        expect(end.state).toBe("failed");
        expect(end.problem).toBe("local-mode");
        expect(end.reply).toBe("");
        expect(await readNoteTextblocks(env.core, mind.id)).toEqual([]);
      } finally {
        releaseLanding.open();
      }
    }
  });

  // protects=Item 5 (#4392): words said before start_writing stay in the reply in every shape when a later Tool call runs (last-part, joined, growing closing, split closing, end-only closing, quiet post-tool, and Chinese without whitespace), and switch-off behaviour is unchanged; fails_when=pre-writing prose is dropped after a later Tool call
  it("Item 5: keeps words said before start_writing in every shape with a later Tool call, and leaves switch-off unchanged", async () => {
    const pre = "Words before the writing.";
    const writing = "Writing paragraph for the note.";

    interface PostToolShape {
      name: string;
      pre: string;
      writing: string;
      postSaid: readonly string[];
      finalReply: string;
      expectedReply: string;
    }

    const shapes: PostToolShape[] = [
      {
        name: "last-part reply after post-Tool said",
        pre,
        writing,
        postSaid: ["Done."],
        finalReply: "Done.",
        expectedReply: `${pre}\n\nDone.`,
      },
      {
        name: "joined reply after post-Tool said",
        pre,
        writing,
        postSaid: ["Done."],
        finalReply: `${pre}\n\n${writing}\n\nDone.`,
        expectedReply: `${pre}\n\nDone.`,
      },
      {
        name: "growing post-Tool closing with last-part reply",
        pre,
        writing,
        postSaid: ["Checked", "Checked the note."],
        finalReply: "Checked the note.",
        expectedReply: `${pre}\n\nChecked the note.`,
      },
      {
        name: "two separate post-Tool said items with last-part reply",
        pre,
        writing,
        postSaid: ["First check.", "Second check."],
        finalReply: "Second check.",
        expectedReply: `${pre}\n\nFirst check.\n\nSecond check.`,
      },
      {
        name: "end-only post-Tool reply with no post-Tool said",
        pre,
        writing,
        postSaid: [],
        finalReply: "Done.",
        expectedReply: `${pre}\n\nDone.`,
      },
      {
        name: "quiet after post-Tool with empty end.reply",
        pre,
        writing,
        postSaid: [],
        finalReply: "",
        expectedReply: pre,
      },
      {
        name: "quiet after post-Tool with writing echoed as end.reply",
        pre,
        writing,
        postSaid: [],
        finalReply: writing,
        expectedReply: pre,
      },
      {
        name: "Chinese with no whitespace around writing keeps exact spacing",
        pre: "我写好了：",
        writing: "渡轮全年运送了乘客。",
        postSaid: ["请查看。"],
        finalReply: "我写好了：渡轮全年运送了乘客。请查看。",
        expectedReply: "我写好了：请查看。",
      },
    ];

    let activeShape = shapes[0];
    const env = await setupEnv(async (agent, request) => {
      const sc = activeShape;
      if (!sc) throw new Error("Missing shape");
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const read = structured<{ version: string }>(
        await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
      );
      request.progress?.({ kind: "said", text: sc.pre });
      structured(
        await agent.callTool({
          name: "start_writing",
          arguments: { mindId, paragraph: "¶1+", version: read.version },
        }),
      );
      request.progress?.({ kind: "said", text: `${sc.writing}\n` });
      structured(await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }));
      for (const part of sc.postSaid) {
        request.progress?.({ kind: "said", text: part });
      }
      return { kind: "finished", reply: sc.finalReply };
    });

    for (const sc of shapes) {
      activeShape = sc;
      const mind = await env.core.createMind({ title: sc.name, folderId: env.folder.id });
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

      expect(end.state, sc.name).toBe("landed");
      expect(end.problem, sc.name).toBeNull();
      expect(end.reply, sc.name).toBe(sc.expectedReply);
      expect(await readNoteTextblocks(env.core, mind.id), sc.name).toEqual([
        "Opening line.",
        sc.writing,
      ]);
    }

    // Switch off: reply behaviour and payloads are untouched (no start_writing path active).
    {
      const envOff = await setupEnv(
        async (agent, request) => {
          const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
          request.progress?.({ kind: "said", text: pre });
          structured(
            await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
          );
          request.progress?.({ kind: "said", text: "Done." });
          return { kind: "finished", reply: "Done." };
        },
        { conversationFiles: false },
      );
      const mind = await envOff.core.createMind({
        title: "Switch off parity",
        folderId: envOff.folder.id,
      });
      const end = await envOff.waitEnd(
        await envOff.core.askInNote({
          mindId: mind.id,
          pairingId: envOff.pairing.id,
          words: "Check the note",
        }),
      );
      expect(end.state).toBe("landed");
      expect(end.reply).toBe("Done.");
    }
  });
});
