/**
 * Core integration tests for the Stop rule across Note conversations (Part of #4392):
 * Stop keeps what the User has already seen.
 * - Words of the AI's reply stay in the conversation as the stopped turn's text (live & after restart).
 * - Words already in the Note stay there with Undo (`applied`, `noteChanges`, `changedCount > 0`).
 * - Switch-off (legacy) path keeps the exact same words across every moment Stop can be pressed.
 */

import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import type { Core } from "../../src/core";
import type { OwnAiRunner } from "../../src/core/adapters";
import { ALL_SHARED_ID, type NoteTurnEvent } from "../../src/core/api";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { translate } from "../../src/shared/i18n";
import { pendingProposals } from "../../src/shared/proposals";
import {
  agentsAdapter,
  buildAgentShim,
  connectLegacyAgent,
  startAgentsCore,
} from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { startCore } from "../helpers/core";
import { createSourceFolder } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { readMind } from "../helpers/minds";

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

const waitAbort = (signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    signal.addEventListener("abort", () => resolve(), { once: true });
  });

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

async function countPendingProposals(core: Core, mindId: string): Promise<number> {
  const client = await connectToMind(core, mindId);
  await client.settled();
  const count = pendingProposals(client.blocks).length;
  client.doc.destroy();
  return count;
}

async function setupEnv(
  act: (agent: Agent, request: RunRequest) => Promise<RunEnd>,
  options: { conversationFiles: boolean },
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
  const { core, dataDir } = await startAgentsCore(
    checkingModel({}, []),
    {
      ownAi: adapter,
      ...(options.conversationFiles && { conversationFiles: true, conversationFilesStore: store }),
    },
    { modelSetUp: false },
  );
  let activeCore: Core = core;
  onTestFinished(async () => {
    await activeCore.close();
  });
  await core.setAgentsEnabled(true);
  const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
  const connected = await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [ALL_SHARED_ID],
    propose: true,
  });
  core.on("consent.requested", (req) => {
    void core.respondToConsent(req.requestId, true);
  });

  const ended = new Map<string, NoteTurnEvent>();
  const waiters: Array<() => void> = [];
  const off = core.on("agents.noteTurn", (ev) => {
    if (ev.state === "landed" || ev.state === "failed" || ev.state === "stopped") {
      ended.set(ev.turnId, ev);
      for (const wake of waiters.splice(0)) wake();
    }
  });
  onTestFinished(() => off());

  const waitEnd = async (turnId: string): Promise<NoteTurnEvent> => {
    while (!ended.has(turnId)) {
      await new Promise<void>((resolve) => waiters.push(resolve));
    }
    const ev = ended.get(turnId);
    if (!ev) throw new Error(`Missing ended event for ${turnId}`);
    return ev;
  };

  return {
    core,
    folder,
    pairing: connected.pairing,
    waitEnd,
    async reopen(): Promise<Core> {
      await activeCore.close();
      activeCore = startCore(dataDir, {
        ownAi: adapter,
        ...(options.conversationFiles && {
          conversationFiles: true,
          conversationFilesStore: store,
        }),
        agents: await agentsAdapter(dataDir),
      });
      return activeCore;
    },
  };
}

describe("Stop keeps what the User has already seen (#4392)", () => {
  // protects=Box 2 (#4392): Stop while a start_writing stream is in progress (before landing starts) keeps the already-streamed writing (plus any pre-writing prose) in the stopped reply across failed, finished, and thrown runner exits, drops nothing seen and leaks nothing emitted after Stop, clears the draft, leaves the Note unchanged, and survives a restart; fails_when=Stop mid-writing drops streamed text or keeps post-Stop text
  it.each(["failed", "finished", "throw"] as const)(
    "Box 2: Stop while writing is streaming (%s exit) keeps said writing without notice, live and after restart",
    async (exitKind) => {
      const midStream = gate();
      const notice = translate("en", "agents.propose.replyFallbackOther");
      const prose = "Checking the harbour log first.";
      const streamedBeforeStop = "First sentence\nstreamed before Stop.";
      const extraAfterStop = "Extra sentence emitted after Stop.";

      const env = await setupEnv(
        async (agent, request) => {
          const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
          request.progress?.({ kind: "said", text: prose });
          structured(
            await agent.callTool({
              name: "start_writing",
              arguments: { mindId, paragraph: "¶0+" },
            }),
          );
          request.progress?.({ kind: "said", text: "First sentence\n", delta: "First sentence\n" });
          request.progress?.({
            kind: "said",
            text: streamedBeforeStop,
            delta: "streamed before Stop.",
          });
          midStream.reached();
          await waitAbort(request.signal);
          request.progress?.({
            kind: "said",
            text: `${streamedBeforeStop} ${extraAfterStop}`,
            delta: ` ${extraAfterStop}`,
          });
          if (exitKind === "throw") throw new Error("aborted");
          if (exitKind === "finished") {
            return {
              kind: "finished",
              reply: `${prose}\n\n${streamedBeforeStop} ${extraAfterStop}`,
            };
          }
          return { kind: "failed", reason: "other" };
        },
        { conversationFiles: true },
      );

      const mind = await env.core.createMind({
        title: `Box2 ${exitKind}`,
        folderId: env.folder.id,
      });
      const start = await env.core.askInNote({
        mindId: mind.id,
        pairingId: env.pairing.id,
        words: "Write a summary.",
      });
      if (start.kind !== "started") throw new Error(`Expected started, got ${start.kind}`);
      await midStream.at;
      expect(await env.core.noteDrafts()).toHaveLength(1);

      await env.core.stopInNote(start.conversationId);
      const end = await env.waitEnd(start.turnId);

      const expectedReply = `${prose}\n\n${streamedBeforeStop}`;
      expect(end.state).toBe("stopped");
      expect(end.problem).toBeNull();
      expect(end.applied).toEqual([]);
      expect(end.reply).toBe(expectedReply);
      expect(end.reply).not.toContain(notice);
      expect(end.reply).not.toContain(extraAfterStop);
      expect(await env.core.noteDrafts()).toEqual([]);
      expect(await readNoteTextblocks(env.core, mind.id)).toEqual([]);
      expect(await countPendingProposals(env.core, mind.id)).toBe(0);

      const reopened = await env.reopen();
      const stored = (await reopened.noteConversation(start.conversationId)).find(
        (each) => each.id === start.turnId,
      );
      expect(stored).toMatchObject({
        outcome: "stopped",
        problem: null,
        reply: expectedReply,
        changedCount: 0,
      });
      expect(await readNoteTextblocks(reopened, mind.id)).toEqual([]);
    },
  );

  // protects=Box 2 + landed-not-yet-ended (#4392): when writing #1 already landed in the host Note and writing #2 is still streaming when Stop is pressed, writing #1 stays in the Note with changedCount > 0 and Undo offered while writing #2 stays in the stopped reply without duplicating writing #1, both live and after a restart; fails_when=writing #1 is duplicated or loses changedCount/noteChanges, or writing #2 is lost
  it("Stop mid-second-writing keeps landed first writing in Note (with Undo) and second writing in reply", async () => {
    const midSecond = gate();
    const firstWriting = "First section already landed in the Note.";
    const secondWriting = "Second section still streaming at Stop.";

    const env = await setupEnv(
      async (agent, request) => {
        const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
        structured(
          await agent.callTool({ name: "start_writing", arguments: { mindId, paragraph: "¶0+" } }),
        );
        request.progress?.({ kind: "said", text: `${firstWriting}\n` });
        // read_mind flushes writing #1 into the Note before starting writing #2.
        const read = structured<{ version: string }>(
          await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
        );
        structured(
          await agent.callTool({
            name: "start_writing",
            arguments: { mindId, paragraph: "¶1+", version: read.version },
          }),
        );
        request.progress?.({ kind: "said", text: secondWriting });
        midSecond.reached();
        await waitAbort(request.signal);
        return { kind: "failed", reason: "other" };
      },
      { conversationFiles: true },
    );

    const mind = await env.core.createMind({ title: "Two writings stop", folderId: env.folder.id });
    const start = await env.core.askInNote({
      mindId: mind.id,
      pairingId: env.pairing.id,
      words: "Write two sections.",
    });
    if (start.kind !== "started") throw new Error(`Expected started, got ${start.kind}`);
    await midSecond.at;

    await env.core.stopInNote(start.conversationId);
    const end = await env.waitEnd(start.turnId);

    expect(end.state).toBe("stopped");
    expect(end.problem).toBeNull();
    expect(end.applied.length).toBeGreaterThan(0);
    expect(end.noteChanges?.some((c) => c.mindId === mind.id && c.added > 0)).toBe(true);
    expect(end.reply).toBe(secondWriting);
    expect(end.reply).not.toContain(firstWriting);
    expect(await readNoteTextblocks(env.core, mind.id)).toEqual([firstWriting]);

    const reopened = await env.reopen();
    const stored = (await reopened.noteConversation(start.conversationId)).find(
      (each) => each.id === start.turnId,
    );
    expect(stored).toMatchObject({
      outcome: "stopped",
      problem: null,
      reply: secondWriting,
    });
    expect(stored?.changedCount ?? 0).toBeGreaterThan(0);
    expect(stored?.noteChanges?.some((c) => c.mindId === mind.id && c.added > 0)).toBe(true);
    expect(await readNoteTextblocks(reopened, mind.id)).toEqual([firstWriting]);
  });

  // protects=full Stop-moment parity across files switch ON and switch OFF (before first word, while thinking, reply streaming, landed-not-yet-ended, queued follow-up), live and after restart; fails_when=either path loses streamed words, drops landed Note changes, or fails to hand on a queued follow-up
  it.each([false, true] as const)(
    "Stop moments stay consistent live and after restart (conversationFiles=%s)",
    async (conversationFiles) => {
      // 1. Before the first word
      {
        const entered = gate();
        const env = await setupEnv(
          async (_agent, request) => {
            entered.reached();
            await waitAbort(request.signal);
            return { kind: "failed", reason: "other" };
          },
          { conversationFiles },
        );
        const mind = await env.core.createMind({ title: "Before word", folderId: env.folder.id });
        const start = await env.core.askInNote({
          mindId: mind.id,
          pairingId: env.pairing.id,
          words: "Hello",
        });
        if (start.kind !== "started") throw new Error("Expected started");
        await entered.at;
        await env.core.stopInNote(start.conversationId);
        const end = await env.waitEnd(start.turnId);
        expect(end).toMatchObject({ state: "stopped", problem: null, reply: "", applied: [] });
        const reopened = await env.reopen();
        const stored = (await reopened.noteConversation(start.conversationId)).at(-1);
        expect(stored).toMatchObject({
          outcome: "stopped",
          problem: null,
          reply: "",
          changedCount: 0,
        });
      }

      // 2. While thinking
      {
        const thinking = gate();
        const env = await setupEnv(
          async (_agent, request) => {
            request.progress?.({ kind: "thinking", text: "Planning the outline." });
            thinking.reached();
            await waitAbort(request.signal);
            return { kind: "failed", reason: "other" };
          },
          { conversationFiles },
        );
        const mind = await env.core.createMind({ title: "Thinking", folderId: env.folder.id });
        const start = await env.core.askInNote({
          mindId: mind.id,
          pairingId: env.pairing.id,
          words: "Outline this",
        });
        if (start.kind !== "started") throw new Error("Expected started");
        await thinking.at;
        await env.core.stopInNote(start.conversationId);
        const end = await env.waitEnd(start.turnId);
        expect(end).toMatchObject({ state: "stopped", problem: null, reply: "", applied: [] });
        const reopened = await env.reopen();
        const stored = (await reopened.noteConversation(start.conversationId)).at(-1);
        expect(stored).toMatchObject({
          outcome: "stopped",
          problem: null,
          reply: "",
          changedCount: 0,
        });
      }

      // 3. Reply streaming
      {
        const streaming = gate();
        const partial = "The harbour ferry ran twelve trips.";
        const env = await setupEnv(
          async (_agent, request) => {
            request.progress?.({ kind: "said", text: partial });
            streaming.reached();
            await waitAbort(request.signal);
            return { kind: "failed", reason: "other" };
          },
          { conversationFiles },
        );
        const mind = await env.core.createMind({ title: "Reply stream", folderId: env.folder.id });
        const start = await env.core.askInNote({
          mindId: mind.id,
          pairingId: env.pairing.id,
          words: "How many trips?",
        });
        if (start.kind !== "started") throw new Error("Expected started");
        await streaming.at;
        await env.core.stopInNote(start.conversationId);
        const end = await env.waitEnd(start.turnId);
        expect(end).toMatchObject({ state: "stopped", problem: null, reply: partial, applied: [] });
        const reopened = await env.reopen();
        const stored = (await reopened.noteConversation(start.conversationId)).at(-1);
        expect(stored).toMatchObject({ outcome: "stopped", problem: null, reply: partial });
      }

      // 4. Landed and not yet ended (AI wrote to the Note, kept going, then Stop arrived)
      {
        const afterLand = gate();
        const landedParagraph = "Landed before Stop.";
        const trailingReply = "Now checking the second detail.";
        const env = await setupEnv(
          async (agent, request) => {
            const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
            if (conversationFiles) {
              structured(
                await agent.callTool({
                  name: "start_writing",
                  arguments: { mindId, paragraph: "¶0+" },
                }),
              );
              request.progress?.({ kind: "said", text: `${landedParagraph}\n` });
              structured(
                await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
              );
            } else {
              structured(
                await agent.callTool({
                  name: "propose_changes",
                  arguments: { mindId, changes: [{ paragraph: "¶0+", text: landedParagraph }] },
                }),
              );
            }
            request.progress?.({ kind: "said", text: trailingReply });
            afterLand.reached();
            await waitAbort(request.signal);
            return { kind: "failed", reason: "other" };
          },
          { conversationFiles },
        );
        const mind = await env.core.createMind({
          title: "Landed mid-run",
          folderId: env.folder.id,
        });
        const start = await env.core.askInNote({
          mindId: mind.id,
          pairingId: env.pairing.id,
          words: "Add the note and check.",
        });
        if (start.kind !== "started") throw new Error("Expected started");
        await afterLand.at;
        await env.core.stopInNote(start.conversationId);
        const end = await env.waitEnd(start.turnId);
        expect(end.state).toBe("stopped");
        expect(end.problem).toBeNull();
        expect(end.applied.length).toBeGreaterThan(0);
        expect(end.reply).toBe(trailingReply);
        expect(await readNoteTextblocks(env.core, mind.id)).toEqual([landedParagraph]);

        const reopened = await env.reopen();
        const stored = (await reopened.noteConversation(start.conversationId)).at(-1);
        expect(stored).toMatchObject({ outcome: "stopped", problem: null, reply: trailingReply });
        expect(stored?.changedCount ?? 0).toBeGreaterThan(0);
        expect(stored?.noteChanges?.some((c) => c.mindId === mind.id && c.added > 0)).toBe(true);
        expect(await readNoteTextblocks(reopened, mind.id)).toEqual([landedParagraph]);
      }

      // 5. With one follow-up queued (not yet taken when Stop is pressed)
      {
        const midFirst = gate();
        let runs = 0;
        const firstPartial = "First turn partial before Stop.";
        const secondAnswer = "Queued follow-up answered in next run.";
        const env = await setupEnv(
          async (_agent, request) => {
            runs += 1;
            if (runs === 2) return { kind: "finished", reply: secondAnswer };
            request.progress?.({ kind: "said", text: firstPartial });
            midFirst.reached();
            await waitAbort(request.signal);
            return { kind: "failed", reason: "other" };
          },
          { conversationFiles },
        );
        const mind = await env.core.createMind({ title: "Queued stop", folderId: env.folder.id });
        const first = await env.core.askInNote({
          mindId: mind.id,
          pairingId: env.pairing.id,
          words: "First question",
        });
        if (first.kind !== "started") throw new Error("Expected started");
        await midFirst.at;
        const second = await env.core.askInNote({
          mindId: mind.id,
          pairingId: env.pairing.id,
          conversationId: first.conversationId,
          words: "Queued question",
        });
        if (second.kind !== "sent") throw new Error(`Expected sent, got ${second.kind}`);

        await env.core.stopInNote(first.conversationId);
        const [end1, end2] = await Promise.all([
          env.waitEnd(first.turnId),
          env.waitEnd(second.turnId),
        ]);
        expect(runs).toBe(2);
        expect(end1).toMatchObject({ state: "stopped", problem: null, reply: firstPartial });
        expect(end2).toMatchObject({ state: "landed", problem: null, reply: secondAnswer });

        const reopened = await env.reopen();
        const persisted = await reopened.noteConversation(first.conversationId);
        expect(persisted.find((each) => each.id === first.turnId)).toMatchObject({
          outcome: "stopped",
          reply: firstPartial,
        });
        expect(persisted.find((each) => each.id === second.turnId)).toMatchObject({
          outcome: "landed",
          reply: secondAnswer,
        });
      }
    },
  );
});
