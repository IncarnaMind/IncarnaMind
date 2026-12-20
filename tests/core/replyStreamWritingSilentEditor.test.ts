/**
 * Core integration tests for #4431 follow-ups (Part of #4392):
 * - Item 2: `reconcileAndClearLandings` bounds a never-settling `OpenNoteEditor.acceptInEditor`
 *   with `RECONCILE_SETTLE_MS` (pre-Tool wait, end-of-request drain, and Stop). When the core
 *   limit passes with the editor silent, staged proposals are rolled back so a later apply finds
 *   nothing to apply, and the writing stays only in the reply; if the editor had already applied
 *   in Y.Doc before the limit passed, core confirms `"applied"` so the writing stays only in the
 *   Note.
 * - Item 3b: Deleting the Note being written to during the editor hand-over and then pressing
 *   Stop keeps the writing in the stopped reply without a "not placed" notice.
 */
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { Core } from "../../src/core";
import type { OpenNoteEditor, OwnAiRunner } from "../../src/core/adapters";
import { LANDING_DRAIN_MS, RECONCILE_SETTLE_MS } from "../../src/core/agents/replyWriting";
import { reconcileAndClearLandings } from "../../src/core/agents/replyWritingDrain";
import {
  emptyReplyWritingState,
  type InFlightLanding,
  type ReplySegment,
  type ReplyWritingTurn,
} from "../../src/core/agents/replyWritingTypes";
import { ALL_SHARED_ID, type NoteRequestStart, type NoteTurnEvent } from "../../src/core/api";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { translate } from "../../src/shared/i18n";
import { decideProposals, pendingProposals } from "../../src/shared/proposals";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { createSourceFolder } from "../helpers/documents";
import { connectToMind, type MindClient } from "../helpers/mindClient";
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

async function countPendingProposals(core: Core, mindId: string): Promise<number> {
  const client = await connectToMind(core, mindId);
  await client.settled();
  const count = pendingProposals(client.blocks).length;
  client.doc.destroy();
  return count;
}

async function applyStagedInEditor(client: MindClient, request: string): Promise<number> {
  await client.settled();
  const matching = pendingProposals(client.blocks).filter((ref) => ref.request === request).length;
  client.doc.transact(() => {
    decideProposals(client.blocks, (ref) => ref.request === request, "accept");
  }, "editor");
  await client.settled();
  return matching;
}

async function setupEnv(
  act: (agent: Agent, request: RunRequest) => Promise<RunEnd>,
  openNoteEditor: OpenNoteEditor,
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
      agents: { openNoteEditor },
    },
    { modelSetUp: false },
  );
  onTestFinished(async () => {
    vi.useRealTimers();
    await core.close();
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
  return { core, folder, pairing: connected.pairing };
}

async function askAndWait(
  core: Core,
  input: { mindId: string; pairingId: string; words: string },
  afterStart?: (started: Extract<NoteRequestStart, { kind: "started" }>) => Promise<void>,
): Promise<NoteTurnEvent> {
  let done!: (event: NoteTurnEvent) => void;
  const finished = new Promise<NoteTurnEvent>((resolve) => {
    done = resolve;
  });
  let targetId: string | null = null;
  const off = core.on("agents.noteTurn", (event) => {
    if (
      targetId &&
      event.conversationId === targetId &&
      (event.state === "landed" || event.state === "failed" || event.state === "stopped")
    ) {
      off();
      done(event);
    }
  });
  try {
    const started = await core.askInNote({
      mindId: input.mindId,
      pairingId: input.pairingId,
      words: input.words,
    });
    if (started.kind !== "started") throw new Error(`Expected started, got ${started.kind}`);
    targetId = started.conversationId;
    if (afterStart) await afterStart(started);
    return await finished;
  } finally {
    off();
  }
}

async function createAiOwnedNote(
  core: Core,
  agent: Agent,
  folderId: string,
  title: string,
  markdown: string,
): Promise<{ mindId: string; version: string; client: MindClient }> {
  const created = structured<{ mindId: string }>(
    await agent.callTool({ name: "create_mind", arguments: { title, markdown, folderId } }),
  );
  const read = structured<{ version: string }>(
    await agent.callTool({
      name: "read_mind",
      arguments: { mindId: created.mindId, named: true },
    }),
  );
  const client = await connectToMind(core, created.mindId);
  await client.settled();
  onTestFinished(() => client.doc.destroy());
  return { mindId: created.mindId, version: read.version, client };
}

describe("Never-settling editor core reconcile limit and delete-Note-during-handover Stop (#4392)", () => {
  // protects=Item 2 pre-Tool wait: when openNoteEditor.acceptInEditor never settles after the 8 s cancel, core bounds reconciliation at RECONCILE_SETTLE_MS, rolls back staged proposals, keeps copy text only in reply, and a later editor apply finds nothing to apply; fails_when=reconcileAndClearLandings hangs forever or leaves staged proposals for a late editor apply
  it("pre-Tool wait: never-settling editor settles at RECONCILE_SETTLE_MS, rolls back staged proposals, and late apply finds nothing", async () => {
    let clientRef: MindClient | null = null;
    let capturedRequest = "";
    const readyForTool = gate();
    const enteredAccept = gate();
    const toolSettled = gate();
    const finishAct = gate();
    let refusalText = "";

    const editor: OpenNoteEditor = {
      async prepareWrite() {
        return { open: true, busy: false, token: `tok-${randomUUID()}` };
      },
      acceptInEditor(input) {
        capturedRequest = input.request;
        enteredAccept.reached();
        return new Promise(() => undefined);
      },
    };

    const opening = "Initial paragraph.";
    const writing = "Silent editor pre-Tool writing kept only in reply.";
    let aiMindId = "";

    const env = await setupEnv(async (agent, request) => {
      const created = await createAiOwnedNote(
        env.core,
        agent,
        env.folder.id,
        "Silent pre-tool",
        opening,
      );
      aiMindId = created.mindId;
      clientRef = created.client;
      structured(
        await agent.callTool({
          name: "start_writing",
          arguments: { mindId: aiMindId, version: created.version, paragraph: "¶end+" },
        }),
      );
      request.progress?.({ kind: "said", text: `${writing}\n` });
      readyForTool.reached();
      await readyForTool.shut;

      const res = await agent.callTool({
        name: "read_mind",
        arguments: { mindId: aiMindId, named: true },
      });
      refusalText = refusal(res);
      toolSettled.reached();
      await finishAct.shut;
      return { kind: "finished", reply: "" };
    }, editor);

    const hostMind = await env.core.createMind({ title: "Host" });
    const notice = translate("en", "agents.propose.replyFallbackOther");
    try {
      const end = await askAndWait(
        env.core,
        { mindId: hostMind.id, pairingId: env.pairing.id, words: "Write and read." },
        async () => {
          await readyForTool.at;
          vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
          readyForTool.open();
          await enteredAccept.at;
          await nextImmediate();
          await vi.advanceTimersByTimeAsync(LANDING_DRAIN_MS);
          await vi.advanceTimersByTimeAsync(RECONCILE_SETTLE_MS);
          await toolSettled.at;
          vi.useRealTimers();
          finishAct.open();
        },
      );

      expect(refusalText).toBe(
        translate("en", "agents.propose.previousWritingTimedOut", { tool: "read_mind" }),
      );
      expect(end.state).toBe("landed");
      expect(end.problem).toBe("writing-in-reply");
      expect(end.reply).toBe(`${notice}\n\n${writing}`);
      expect(await countPendingProposals(env.core, aiMindId)).toBe(0);

      // A late apply from the silent editor must find zero pending proposals to apply.
      if (!clientRef) throw new Error("Missing clientRef");
      expect(await applyStagedInEditor(clientRef, capturedRequest)).toBe(0);
      expect(await readNoteTextblocks(env.core, aiMindId)).toEqual(["Silent pre-tool", opening]);
    } finally {
      readyForTool.open();
      finishAct.open();
    }
  });

  // protects=Item 2 end-of-request drain: when openNoteEditor.acceptInEditor never settles after the 8 s drain cancel, core bounds reconciliation at RECONCILE_SETTLE_MS, rolls back staged proposals, keeps copy text only in reply, and a later editor apply finds nothing to apply; fails_when=drain hangs forever or leaves staged proposals pending
  it("end-of-request drain: never-settling editor settles at RECONCILE_SETTLE_MS, rolls back, and late apply finds nothing", async () => {
    let clientRef: MindClient | null = null;
    let capturedRequest = "";
    const readyToEnd = gate();
    const enteredAccept = gate();

    const editor: OpenNoteEditor = {
      async prepareWrite() {
        return { open: true, busy: false, token: `tok-${randomUUID()}` };
      },
      acceptInEditor(input) {
        capturedRequest = input.request;
        enteredAccept.reached();
        return new Promise(() => undefined);
      },
    };

    const opening = "Opening line.";
    const writing = "Silent editor end-of-request writing kept only in reply.";
    let aiMindId = "";

    const env = await setupEnv(async (agent, request) => {
      const created = await createAiOwnedNote(
        env.core,
        agent,
        env.folder.id,
        "Silent end",
        opening,
      );
      aiMindId = created.mindId;
      clientRef = created.client;
      structured(
        await agent.callTool({
          name: "start_writing",
          arguments: { mindId: aiMindId, version: created.version, paragraph: "¶end+" },
        }),
      );
      request.progress?.({ kind: "said", text: writing });
      readyToEnd.reached();
      await readyToEnd.shut;
      return { kind: "finished", reply: writing };
    }, editor);

    const hostMind = await env.core.createMind({ title: "Host" });
    const notice = translate("en", "agents.propose.replyFallbackOther");
    try {
      const end = await askAndWait(
        env.core,
        { mindId: hostMind.id, pairingId: env.pairing.id, words: "Write." },
        async () => {
          await readyToEnd.at;
          vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
          readyToEnd.open();
          await enteredAccept.at;
          await nextImmediate();
          await vi.advanceTimersByTimeAsync(LANDING_DRAIN_MS);
          await vi.advanceTimersByTimeAsync(RECONCILE_SETTLE_MS);
          vi.useRealTimers();
        },
      );

      expect(end.state).toBe("landed");
      expect(end.problem).toBe("writing-in-reply");
      expect(end.reply).toBe(`${notice}\n\n${writing}`);
      expect(await countPendingProposals(env.core, aiMindId)).toBe(0);

      if (!clientRef) throw new Error("Missing clientRef");
      expect(await applyStagedInEditor(clientRef, capturedRequest)).toBe(0);
      expect(await readNoteTextblocks(env.core, aiMindId)).toEqual(["Silent end", opening]);
    } finally {
      readyToEnd.open();
    }
  });

  // protects=Item 2 Stop: when Stop is pressed while openNoteEditor.acceptInEditor never settles (both pre-Tool and end-of-request), core bounds reconciliation at RECONCILE_SETTLE_MS, rolls back staged proposals, keeps writing in the stopped reply without a notice, and a later editor apply finds nothing to apply; fails_when=Stop hangs forever or leaves staged proposals pending
  it.each(["pre-tool", "end-of-request"] as const)(
    "Stop (%s): never-settling editor settles at RECONCILE_SETTLE_MS, rolls back, keeps stopped reply, and late apply finds nothing",
    async (waitPoint) => {
      let clientRef: MindClient | null = null;
      let capturedRequest = "";
      const enteredAccept = gate();
      const toolSettled = gate();
      const finishAct = gate();

      const editor: OpenNoteEditor = {
        async prepareWrite() {
          return { open: true, busy: false, token: `tok-${randomUUID()}` };
        },
        acceptInEditor(input) {
          capturedRequest = input.request;
          enteredAccept.reached();
          return new Promise(() => undefined);
        },
      };

      const opening = "Opening line.";
      const writing = `Silent editor stopped (${waitPoint}).`;
      let aiMindId = "";

      const env = await setupEnv(async (agent, request) => {
        const created = await createAiOwnedNote(
          env.core,
          agent,
          env.folder.id,
          `Silent stop ${waitPoint}`,
          opening,
        );
        aiMindId = created.mindId;
        clientRef = created.client;
        structured(
          await agent.callTool({
            name: "start_writing",
            arguments: { mindId: aiMindId, version: created.version, paragraph: "¶end+" },
          }),
        );
        request.progress?.({
          kind: "said",
          text: waitPoint === "pre-tool" ? `${writing}\n` : writing,
        });
        if (waitPoint === "pre-tool") {
          const res = await agent.callTool({
            name: "read_mind",
            arguments: { mindId: aiMindId, named: true },
          });
          expect(refusal(res)).toBe(translate("en", "agents.problem.stopped"));
          toolSettled.reached();
          await finishAct.shut;
          return { kind: "finished", reply: "" };
        }
        return { kind: "finished", reply: writing };
      }, editor);

      const hostMind = await env.core.createMind({ title: "Host" });
      const notice = translate("en", "agents.propose.replyFallbackOther");
      try {
        const end = await askAndWait(
          env.core,
          { mindId: hostMind.id, pairingId: env.pairing.id, words: "Write." },
          async (started) => {
            await enteredAccept.at;
            vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
            await env.core.stopInNote(started.conversationId);
            await nextImmediate();
            await vi.advanceTimersByTimeAsync(RECONCILE_SETTLE_MS);
            vi.useRealTimers();
            if (waitPoint === "pre-tool") {
              await toolSettled.at;
              finishAct.open();
            }
          },
        );

        expect(end.state).toBe("stopped");
        expect(end.problem).toBeNull();
        expect(end.reply).toBe(writing);
        expect(end.reply).not.toContain(notice);
        expect(await countPendingProposals(env.core, aiMindId)).toBe(0);

        if (!clientRef) throw new Error("Missing clientRef");
        expect(await applyStagedInEditor(clientRef, capturedRequest)).toBe(0);
        expect(await readNoteTextblocks(env.core, aiMindId)).toEqual([
          `Silent stop ${waitPoint}`,
          opening,
        ]);
      } finally {
        finishAct.open();
      }
    },
  );

  // protects=Item 2 already-applied silent editor: if the editor applied the staged change in Y.Doc before RECONCILE_SETTLE_MS passed and then hung without resolving acceptInEditor, core confirms applied from Y.Doc so the writing stays only in the Note with no copy text in reply; fails_when=core puts copy text in the reply even though the Note already holds the writing
  it("end-of-request drain: silent editor that already applied in Y.Doc confirms landed with no copy text", async () => {
    let clientRef: MindClient | null = null;
    const readyToEnd = gate();
    const enteredAccept = gate();

    const editor: OpenNoteEditor = {
      async prepareWrite() {
        return { open: true, busy: false, token: `tok-${randomUUID()}` };
      },
      acceptInEditor(input) {
        if (clientRef) {
          void applyStagedInEditor(clientRef, input.request).then(() => enteredAccept.reached());
        } else {
          enteredAccept.reached();
        }
        return new Promise(() => undefined);
      },
    };

    const opening = "Opening line.";
    const writing = "Already applied in Y.Doc before editor hung.";
    let aiMindId = "";

    const env = await setupEnv(async (agent, request) => {
      const created = await createAiOwnedNote(
        env.core,
        agent,
        env.folder.id,
        "Silent applied",
        opening,
      );
      aiMindId = created.mindId;
      clientRef = created.client;
      structured(
        await agent.callTool({
          name: "start_writing",
          arguments: { mindId: aiMindId, version: created.version, paragraph: "¶end+" },
        }),
      );
      request.progress?.({ kind: "said", text: writing });
      readyToEnd.reached();
      await readyToEnd.shut;
      return { kind: "finished", reply: writing };
    }, editor);

    const hostMind = await env.core.createMind({ title: "Host" });
    const notice = translate("en", "agents.propose.replyFallbackOther");
    try {
      const end = await askAndWait(
        env.core,
        { mindId: hostMind.id, pairingId: env.pairing.id, words: "Write." },
        async () => {
          await readyToEnd.at;
          vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
          readyToEnd.open();
          await enteredAccept.at;
          await nextImmediate();
          await vi.advanceTimersByTimeAsync(LANDING_DRAIN_MS);
          await vi.advanceTimersByTimeAsync(RECONCILE_SETTLE_MS);
          vi.useRealTimers();
        },
      );

      expect(end.state).toBe("landed");
      expect(end.problem).toBeNull();
      expect(end.reply).toBe("");
      expect(end.reply).not.toContain(notice);
      expect(await readNoteTextblocks(env.core, aiMindId)).toEqual([
        "Silent applied",
        opening,
        writing,
      ]);
      expect(await countPendingProposals(env.core, aiMindId)).toBe(0);
    } finally {
      readyToEnd.open();
    }
  });

  // protects=Item 2 direct reconcileAndClearLandings bound: even without an onReconcileTimeout hook, a never-settling handover promise settles at RECONCILE_SETTLE_MS and records copy text; fails_when=reconcileAndClearLandings awaits record.promise forever
  it("reconcileAndClearLandings directly bounds a never-settling handover promise at RECONCILE_SETTLE_MS", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const turn: ReplyWritingTurn = {
        written: "",
        doing: null,
        activeCalls: [],
        readOnly: false,
        keptYours: false,
        newerVersion: false,
      };
      const state = emptyReplyWritingState();
      const segment: ReplySegment = { kind: "writing", text: "Unsettled text." };
      let woke = false;
      const record: InFlightLanding<ReplyWritingTurn> = {
        of: turn,
        mindId: "mind-1",
        callId: "call-1",
        segment,
        trimmed: "Unsettled text.",
        endedTurn: true,
        cancel: new AbortController(),
        handedToEditor: true,
        landed: false,
        settled: false,
        reconciled: false,
        timedOut: false,
        promise: new Promise<void>(() => undefined),
        waitDone: Promise.resolve(),
        wakeWaiters: () => {
          woke = true;
        },
      };
      const allInFlight = new Set([record]);
      const reconciling = new Set<InFlightLanding<ReplyWritingTurn>>();
      const cleared: string[] = [];

      let settled = false;
      const pending = reconcileAndClearLandings(
        allInFlight,
        reconciling,
        () => state,
        (mindId, callId) => cleared.push(`${mindId}:${callId}`),
        () => "timeout",
        () => "Not placed.",
      ).then((allLanded) => {
        settled = true;
        return allLanded;
      });

      await vi.advanceTimersByTimeAsync(RECONCILE_SETTLE_MS - 1);
      expect(settled).toBe(false);

      await vi.advanceTimersByTimeAsync(1);
      expect(await pending).toBe(false);
      expect(record.cancel.signal.aborted).toBe(true);
      expect(record.reconciled).toBe(true);
      expect(record.timedOut).toBe(true);
      expect(woke).toBe(true);
      expect(cleared).toEqual(["mind-1:call-1"]);
      expect(segment.fallback).toBe("Not placed.\n\nUnsettled text.");
      expect(state.fallbackReplies).toEqual(["Not placed.\n\nUnsettled text."]);
      expect(reconciling.size).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  // protects=RECONCILE_SETTLE_MS stays pinned at 3,000 ms (above Electron's 2 s cancel settle, never stretched to 30 s); fails_when=RECONCILE_SETTLE_MS is changed from 3,000 (e.g. to 30,000)
  it("pins the core editor reconcile limit at a literal 3,000 ms", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const turn: ReplyWritingTurn = {
        written: "",
        doing: null,
        activeCalls: [],
        readOnly: false,
        keptYours: false,
        newerVersion: false,
      };
      const state = emptyReplyWritingState();
      const segment: ReplySegment = { kind: "writing", text: "Pinned text." };
      state.segments.push(segment);
      const record: InFlightLanding<ReplyWritingTurn> = {
        of: turn,
        mindId: "mind-pin",
        callId: "call-pin",
        segment,
        trimmed: "Pinned text.",
        endedTurn: true,
        cancel: new AbortController(),
        handedToEditor: true,
        landed: false,
        settled: false,
        reconciled: false,
        timedOut: false,
        promise: new Promise<void>(() => undefined),
        waitDone: Promise.resolve(),
        wakeWaiters: () => undefined,
      };
      const allInFlight = new Set([record]);
      const reconciling = new Set<InFlightLanding<ReplyWritingTurn>>();

      let settled = false;
      const pending = reconcileAndClearLandings(
        allInFlight,
        reconciling,
        () => state,
        () => undefined,
        () => "timeout",
        () => "Not placed.",
      ).then((allLanded) => {
        settled = true;
        return allLanded;
      });

      await vi.advanceTimersByTimeAsync(2_999);
      expect(settled).toBe(false);

      await vi.advanceTimersByTimeAsync(1);
      expect(settled).toBe(true);
      expect(await pending).toBe(false);
      expect(record.timedOut).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  // protects=Item 3b: deleting the Note being written to during an editor hand-over and then pressing Stop keeps the writing in the stopped reply without a "not placed" notice; fails_when=deleting the target Note during hand-over then pressing Stop loses the writing from both Note and reply
  it("Item 3b: deleting the Note being written to during hand-over and then pressing Stop keeps the writing in the reply", async () => {
    const enteredAccept = gate();
    const allowEditorFinish = gate();
    let seenAbort = false;

    const editor: OpenNoteEditor = {
      async prepareWrite() {
        return { open: true, busy: false, token: `tok-${randomUUID()}` };
      },
      async acceptInEditor(_input, signal) {
        enteredAccept.reached();
        await new Promise<void>((resolve) => {
          if (signal?.aborted) {
            seenAbort = true;
            resolve();
            return;
          }
          signal?.addEventListener(
            "abort",
            () => {
              seenAbort = true;
              resolve();
            },
            { once: true },
          );
          void allowEditorFinish.shut.then(resolve);
        });
        return "not-open";
      },
    };

    const opening = "Opening line.";
    const writing = "Writing preserved in reply when target Note is deleted then Stopped.";
    let aiMindId = "";

    const env = await setupEnv(async (agent, request) => {
      const created = await createAiOwnedNote(
        env.core,
        agent,
        env.folder.id,
        "Deleted mid-handover",
        opening,
      );
      aiMindId = created.mindId;
      structured(
        await agent.callTool({
          name: "start_writing",
          arguments: { mindId: aiMindId, version: created.version, paragraph: "¶end+" },
        }),
      );
      request.progress?.({ kind: "said", text: writing });
      return { kind: "finished", reply: writing };
    }, editor);

    const hostMind = await env.core.createMind({ title: "Host" });
    const notice = translate("en", "agents.propose.replyFallbackOther");
    let conversationId = "";
    try {
      const end = await askAndWait(
        env.core,
        { mindId: hostMind.id, pairingId: env.pairing.id, words: "Write." },
        async (started) => {
          conversationId = started.conversationId;
          await enteredAccept.at;
          await env.core.deleteMind(aiMindId);
          await env.core.stopInNote(started.conversationId);
          allowEditorFinish.open();
        },
      );

      expect(seenAbort).toBe(true);
      expect(end.state).toBe("stopped");
      expect(end.problem).toBeNull();
      expect(end.reply).toBe(writing);
      expect(end.reply).not.toContain(notice);
      const stored = await env.core.noteConversation(conversationId);
      expect(stored.at(-1)).toMatchObject({ outcome: "stopped", reply: writing });
    } finally {
      allowEditorFinish.open();
    }
  });
});
