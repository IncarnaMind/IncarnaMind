/**
 * Core integration tests for item 6 of #4431 (Part of #4392):
 * When a `start_writing` reply landing has already been handed to an open Note editor
 * (`OpenNoteEditor.acceptInEditor`), the 8 s wait limit (both before a subsequent Tool call and
 * at the end of a request) and Stop must propagate cancellation to the editor request and
 * reconcile the editor's final outcome before returning a refusal or keeping copy text.
 *
 * One rule: a writing is in exactly one place (either in the Note, or in the reply — never both).
 */

import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { Core } from "../../src/core";
import type {
  OpenNoteAcceptInput,
  OpenNoteAcceptResult,
  OpenNoteEditor,
  OwnAiRunner,
} from "../../src/core/adapters";
import { LANDING_DRAIN_MS } from "../../src/core/agents/replyWriting";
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

async function applyStagedInEditor(client: MindClient, request: string): Promise<void> {
  await client.settled();
  client.doc.transact(() => {
    decideProposals(client.blocks, (ref) => ref.request === request, "accept");
  }, "editor");
  await client.settled();
}

async function setupEnv(
  act: (agent: Agent, request: RunRequest) => Promise<RunEnd>,
  options: {
    openNoteEditor: OpenNoteEditor;
    conversationFiles?: boolean;
    onRunFinally?: () => void;
  },
) {
  await buildAgentShim();
  const conversationsDir = await createSourceFolder();
  const folderFor = async (key: string) => {
    const dir = join(conversationsDir, key);
    await mkdir(dir, { recursive: true });
    return dir;
  };
  let actError: unknown = null;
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
      } catch (error) {
        actError = error;
        throw error;
      } finally {
        await agent.close?.();
        options.onRunFinally?.();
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
      agents: { openNoteEditor: options.openNoteEditor },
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
  return {
    core,
    folder,
    pairing: connected.pairing,
    rethrowActError() {
      if (actError !== null) throw actError;
    },
  };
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

/** Creates an AI-owned Note through `create_mind` so `start_writing` lands through `openNoteEditor`. */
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

describe("start_writing editor-cancel reconciliation (#4392, #4431 item 6)", () => {
  // protects=when the open editor applies before the 8 s limit, both pre-Tool and end-of-request landings work exactly as today with writing only in the Note; fails_when=editor signal breaks normal in-time landings
  it("applies normally before the 8 s limit on both pre-Tool wait and end-of-request wait", async () => {
    let clientRef: MindClient | null = null;
    let acceptCalls = 0;
    const editor: OpenNoteEditor = {
      async prepareWrite() {
        return { open: true, busy: false, token: `tok-${randomUUID()}` };
      },
      async acceptInEditor(input, signal) {
        acceptCalls += 1;
        expect(signal?.aborted).toBe(false);
        if (clientRef) await applyStagedInEditor(clientRef, input.request);
        return "applied";
      },
    };

    const opening = "Opening paragraph.";
    const firstWriting = "First section landed before the limit.";
    const secondWriting = "Second section landed at request end.";
    let aiMindId = "";
    let readBackAfterFirst: string | null = null;

    const env = await setupEnv(
      async (agent, request) => {
        const created = await createAiOwnedNote(
          env.core,
          agent,
          env.folder.id,
          "Fast editor note",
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
        request.progress?.({ kind: "said", text: firstWriting });
        const afterFirst = structured<{ markdown: string; version: string }>(
          await agent.callTool({
            name: "read_mind",
            arguments: { mindId: aiMindId, named: true },
          }),
        );
        readBackAfterFirst = afterFirst.markdown;

        structured(
          await agent.callTool({
            name: "start_writing",
            arguments: { mindId: aiMindId, version: afterFirst.version, paragraph: "¶end+" },
          }),
        );
        request.progress?.({ kind: "said", text: secondWriting });
        return { kind: "finished", reply: `${firstWriting}\n\n${secondWriting}` };
      },
      { openNoteEditor: editor },
    );

    const hostMind = await env.core.createMind({ title: "Host" });
    const end = await askAndWait(env.core, {
      mindId: hostMind.id,
      pairingId: env.pairing.id,
      words: "Write both sections.",
    });

    expect(acceptCalls).toBe(2);
    expect(readBackAfterFirst).toContain(firstWriting);
    expect(end.state).toBe("landed");
    expect(end.problem).toBeNull();
    expect(end.reply).toBe("");
    expect(await readNoteTextblocks(env.core, aiMindId)).toEqual([
      "Fast editor note",
      opening,
      firstWriting,
      secondWriting,
    ]);
    expect(await countPendingProposals(env.core, aiMindId)).toBe(0);
  });

  // protects=when the 8 s pre-Tool wait passes while acceptInEditor is held and cancel arrives in time, the editor refuses before applying, staged proposals roll back, the Tool is refused with previousWritingTimedOut, and the writing stays only in the reply as copy text; fails_when=cancel does not reach acceptInEditor or editor applies after the limit leaving the writing in both Note and reply
  it("pre-Tool wait: cancels held acceptInEditor at 8 s when cancel arrives in time (writing only in reply, never in Note)", async () => {
    let clientRef: MindClient | null = null;
    const readyForTool = gate();
    const enteredAccept = gate();
    const allowEditorFinish = gate();
    const toolSettled = gate();
    const finishAct = gate();
    let seenSignal: AbortSignal | undefined;
    let appliedLate = false;
    let refusalText = "";

    const editor: OpenNoteEditor = {
      async prepareWrite() {
        return { open: true, busy: false, token: `tok-${randomUUID()}` };
      },
      async acceptInEditor(input, signal) {
        seenSignal = signal;
        enteredAccept.reached();
        await new Promise<void>((resolve) => {
          if (signal?.aborted) {
            resolve();
            return;
          }
          signal?.addEventListener("abort", () => resolve(), { once: true });
          void allowEditorFinish.shut.then(resolve);
        });
        if (signal?.aborted) return "changed";
        appliedLate = true;
        if (clientRef) await applyStagedInEditor(clientRef, input.request);
        return "applied";
      },
    };

    const opening = "Initial paragraph.";
    const writing = "Paragraph held past 8 s whose cancel wins.";
    let aiMindId = "";

    const env = await setupEnv(
      async (agent, request) => {
        const created = await createAiOwnedNote(
          env.core,
          agent,
          env.folder.id,
          "Cancel wins pre-tool",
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
      },
      { openNoteEditor: editor },
    );

    const hostMind = await env.core.createMind({ title: "Host" });
    const notice = translate("en", "agents.propose.replyFallbackOther");
    const end = await askAndWait(
      env.core,
      { mindId: hostMind.id, pairingId: env.pairing.id, words: "Write and then read." },
      async () => {
        await readyForTool.at;
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        readyForTool.open();
        await enteredAccept.at;
        await nextImmediate();
        await vi.advanceTimersByTimeAsync(LANDING_DRAIN_MS);
        await toolSettled.at;
        vi.useRealTimers();
        allowEditorFinish.open();
        finishAct.open();
      },
    );

    expect(seenSignal?.aborted).toBe(true);
    expect(appliedLate).toBe(false);
    expect(refusalText).toBe(
      translate("en", "agents.propose.previousWritingTimedOut", { tool: "read_mind" }),
    );
    expect(end.reply).toBe(`${notice}\n\n${writing}`);
    expect(await readNoteTextblocks(env.core, aiMindId)).toEqual(["Cancel wins pre-tool", opening]);
    expect(await countPendingProposals(env.core, aiMindId)).toBe(0);
  });

  // protects=when cancel races apply on the 8 s pre-Tool wait and the editor already applied before cancel arrived, the controller reconciles the applied outcome before refusing: no previousWritingTimedOut refusal, the Tool proceeds seeing the landed writing, and no copy text or "not placed" notice appears in the reply; fails_when=controller refuses with previousWritingTimedOut or adds copy text after editor applied
  it("pre-Tool wait: cancel races apply and applied wins -> counts as landed (Tool proceeds, no copy text)", async () => {
    let clientRef: MindClient | null = null;
    const readyForTool = gate();
    const enteredAccept = gate();
    const allowFinish = gate();
    const toolDone = gate();
    let seenAbort = false;
    let readBackContent = "";

    const editor: OpenNoteEditor = {
      async prepareWrite() {
        return { open: true, busy: false, token: `tok-${randomUUID()}` };
      },
      async acceptInEditor(input, signal) {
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
          void allowFinish.shut.then(resolve);
        });
        // Editor had already committed the apply just as cancel arrived.
        if (clientRef) await applyStagedInEditor(clientRef, input.request);
        return "applied";
      },
    };

    const opening = "Opening line.";
    const writing = "Applied just before cancel reached the editor.";
    let aiMindId = "";

    const env = await setupEnv(
      async (agent, request) => {
        const created = await createAiOwnedNote(
          env.core,
          agent,
          env.folder.id,
          "Apply wins pre-tool",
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
        readyForTool.reached();
        await readyForTool.shut;

        // Must NOT be refused with previousWritingTimedOut because apply won reconciliation.
        const readBack = structured<{ markdown: string }>(
          await agent.callTool({
            name: "read_mind",
            arguments: { mindId: aiMindId, named: true },
          }),
        );
        readBackContent = readBack.markdown;
        toolDone.reached();
        return { kind: "finished", reply: "All checked." };
      },
      { openNoteEditor: editor },
    );

    const hostMind = await env.core.createMind({ title: "Host" });
    const notice = translate("en", "agents.propose.replyFallbackOther");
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
        allowFinish.open();
        vi.useRealTimers();
        await toolDone.at;
      },
    );

    expect(seenAbort).toBe(true);
    expect(readBackContent).toContain(writing);
    expect(end.state).toBe("landed");
    expect(end.problem).toBeNull();
    expect(end.reply).toBe("All checked.");
    expect(end.reply).not.toContain(notice);
    expect(end.reply).not.toContain(writing);
    expect(await readNoteTextblocks(env.core, aiMindId)).toEqual([
      "Apply wins pre-tool",
      opening,
      writing,
    ]);
    expect(await countPendingProposals(env.core, aiMindId)).toBe(0);
  });

  // protects=when the 8 s end-of-request drain passes while acceptInEditor is held and cancel arrives in time, the editor refuses before applying, staged proposals roll back, and writing stays only in the reply as copy text; fails_when=editor applies late into Note while reply also has copy text
  it("end-of-request wait: cancels held acceptInEditor at 8 s when cancel arrives in time (writing only in reply)", async () => {
    let clientRef: MindClient | null = null;
    const readyToEnd = gate();
    const enteredAccept = gate();
    const allowEditorFinish = gate();
    let seenSignal: AbortSignal | undefined;
    let appliedLate = false;

    const editor: OpenNoteEditor = {
      async prepareWrite() {
        return { open: true, busy: false, token: `tok-${randomUUID()}` };
      },
      async acceptInEditor(input, signal) {
        seenSignal = signal;
        enteredAccept.reached();
        await new Promise<void>((resolve) => {
          if (signal?.aborted) {
            resolve();
            return;
          }
          signal?.addEventListener("abort", () => resolve(), { once: true });
          void allowEditorFinish.shut.then(resolve);
        });
        if (signal?.aborted) return "changed";
        appliedLate = true;
        if (clientRef) await applyStagedInEditor(clientRef, input.request);
        return "applied";
      },
    };

    const opening = "Opening line.";
    const writing = "End-of-request writing cancelled in time.";
    let aiMindId = "";

    const env = await setupEnv(
      async (agent, request) => {
        const created = await createAiOwnedNote(
          env.core,
          agent,
          env.folder.id,
          "Cancel wins end",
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
      },
      { openNoteEditor: editor },
    );

    const hostMind = await env.core.createMind({ title: "Host" });
    const notice = translate("en", "agents.propose.replyFallbackOther");
    const end = await askAndWait(
      env.core,
      { mindId: hostMind.id, pairingId: env.pairing.id, words: "Write a paragraph." },
      async () => {
        await readyToEnd.at;
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        readyToEnd.open();
        await enteredAccept.at;
        await nextImmediate();
        await vi.advanceTimersByTimeAsync(LANDING_DRAIN_MS);
        allowEditorFinish.open();
        vi.useRealTimers();
      },
    );

    expect(seenSignal?.aborted).toBe(true);
    expect(appliedLate).toBe(false);
    expect(end.reply).toBe(`${notice}\n\n${writing}`);
    expect(await readNoteTextblocks(env.core, aiMindId)).toEqual(["Cancel wins end", opening]);
    expect(await countPendingProposals(env.core, aiMindId)).toBe(0);
  });

  // protects=when cancel races apply on the 8 s end-of-request wait and the editor already applied, the controller reconciles the applied outcome: state is landed with problem null, no copy text, no "not placed" notice, writing only in the Note; fails_when=reply includes copy text or writing-in-reply even though editor applied
  it("end-of-request wait: cancel races apply and applied wins -> counts as landed with no copy text", async () => {
    let clientRef: MindClient | null = null;
    const readyToEnd = gate();
    const enteredAccept = gate();
    const allowFinish = gate();
    let seenAbort = false;

    const editor: OpenNoteEditor = {
      async prepareWrite() {
        return { open: true, busy: false, token: `tok-${randomUUID()}` };
      },
      async acceptInEditor(input, signal) {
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
          void allowFinish.shut.then(resolve);
        });
        if (clientRef) await applyStagedInEditor(clientRef, input.request);
        return "applied";
      },
    };

    const opening = "Opening line.";
    const writing = "End-of-request writing applied right as 8 s passed.";
    let aiMindId = "";

    const env = await setupEnv(
      async (agent, request) => {
        const created = await createAiOwnedNote(
          env.core,
          agent,
          env.folder.id,
          "Apply wins end",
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
      },
      { openNoteEditor: editor },
    );

    const hostMind = await env.core.createMind({ title: "Host" });
    const notice = translate("en", "agents.propose.replyFallbackOther");
    const end = await askAndWait(
      env.core,
      { mindId: hostMind.id, pairingId: env.pairing.id, words: "Write a paragraph." },
      async () => {
        await readyToEnd.at;
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        readyToEnd.open();
        await enteredAccept.at;
        await nextImmediate();
        await vi.advanceTimersByTimeAsync(LANDING_DRAIN_MS);
        allowFinish.open();
        vi.useRealTimers();
      },
    );

    expect(seenAbort).toBe(true);
    expect(end.state).toBe("landed");
    expect(end.problem).toBeNull();
    expect(end.reply).toBe("");
    expect(end.reply).not.toContain(notice);
    expect(await readNoteTextblocks(env.core, aiMindId)).toEqual([
      "Apply wins end",
      opening,
      writing,
    ]);
    expect(await countPendingProposals(env.core, aiMindId)).toBe(0);
  });

  // protects=when the editor closes during the hand-over, before the 8 s limit it falls back to core-accept cleanly (writing only in Note), while after the 8 s cancel it rolls back without falling back to core-accept (writing only in reply); fails_when=not-open after cancel still runs core-accept and puts writing in both Note and reply
  it("editor closed during hand-over: falls back to core-accept before 8 s, rolls back without core-accept after 8 s cancel", async () => {
    // Part A: editor closes before the 8 s limit -> lands via core-accept (writing only in Note).
    const beforeLimitEditor: OpenNoteEditor = {
      async prepareWrite() {
        return { open: true, busy: false, token: `tok-${randomUUID()}` };
      },
      async acceptInEditor() {
        return "not-open";
      },
    };
    const opening = "Opening line.";
    const beforeWriting = "Landed via core-accept after editor closed in time.";
    let beforeMindId = "";
    const envBefore = await setupEnv(
      async (agent, request) => {
        const created = await createAiOwnedNote(
          envBefore.core,
          agent,
          envBefore.folder.id,
          "Closed before",
          opening,
        );
        beforeMindId = created.mindId;
        structured(
          await agent.callTool({
            name: "start_writing",
            arguments: { mindId: beforeMindId, version: created.version, paragraph: "¶end+" },
          }),
        );
        request.progress?.({ kind: "said", text: beforeWriting });
        return { kind: "finished", reply: beforeWriting };
      },
      { openNoteEditor: beforeLimitEditor },
    );
    const hostA = await envBefore.core.createMind({ title: "Host A" });
    const endA = await askAndWait(envBefore.core, {
      mindId: hostA.id,
      pairingId: envBefore.pairing.id,
      words: "Write.",
    });
    expect(endA.state).toBe("landed");
    expect(endA.problem).toBeNull();
    expect(endA.reply).toBe("");
    expect(await readNoteTextblocks(envBefore.core, beforeMindId)).toEqual([
      "Closed before",
      opening,
      beforeWriting,
    ]);
    expect(await countPendingProposals(envBefore.core, beforeMindId)).toBe(0);

    // Part B: editor closes after 8 s cancel -> must NOT fall back to core-accept (writing only in reply).
    const readyToEnd = gate();
    const enteredAccept = gate();
    const allowClose = gate();
    let seenCloseSignal: AbortSignal | undefined;
    const afterLimitEditor: OpenNoteEditor = {
      async prepareWrite() {
        return { open: true, busy: false, token: `tok-${randomUUID()}` };
      },
      async acceptInEditor(_input, signal) {
        seenCloseSignal = signal;
        enteredAccept.reached();
        await new Promise<void>((resolve) => {
          if (signal?.aborted) {
            resolve();
            return;
          }
          signal?.addEventListener("abort", () => resolve(), { once: true });
          void allowClose.shut.then(resolve);
        });
        return "not-open";
      },
    };
    const afterWriting = "Must stay only in reply when editor closes after cancel.";
    let afterMindId = "";
    const envAfter = await setupEnv(
      async (agent, request) => {
        const created = await createAiOwnedNote(
          envAfter.core,
          agent,
          envAfter.folder.id,
          "Closed after",
          opening,
        );
        afterMindId = created.mindId;
        structured(
          await agent.callTool({
            name: "start_writing",
            arguments: { mindId: afterMindId, version: created.version, paragraph: "¶end+" },
          }),
        );
        request.progress?.({ kind: "said", text: afterWriting });
        readyToEnd.reached();
        await readyToEnd.shut;
        return { kind: "finished", reply: afterWriting };
      },
      { openNoteEditor: afterLimitEditor },
    );
    const hostB = await envAfter.core.createMind({ title: "Host B" });
    const notice = translate("en", "agents.propose.replyFallbackOther");
    const endB = await askAndWait(
      envAfter.core,
      { mindId: hostB.id, pairingId: envAfter.pairing.id, words: "Write." },
      async () => {
        await readyToEnd.at;
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        readyToEnd.open();
        await enteredAccept.at;
        await nextImmediate();
        await vi.advanceTimersByTimeAsync(LANDING_DRAIN_MS);
        allowClose.open();
        vi.useRealTimers();
      },
    );
    expect(seenCloseSignal?.aborted).toBe(true);
    expect(endB.reply).toBe(`${notice}\n\n${afterWriting}`);
    expect(await readNoteTextblocks(envAfter.core, afterMindId)).toEqual(["Closed after", opening]);
    expect(await countPendingProposals(envAfter.core, afterMindId)).toBe(0);
  });

  // protects=when Stop is pressed during an editor hand-over (both pre-Tool and end-of-request, both cancel-wins and apply-wins), the writing stays in exactly one place: stopped reply without notice when cancel wins, or Note only without duplicate stopped reply when editor already applied; fails_when=Stop leaves writing in both Note and stopped reply
  it.each([
    ["pre-tool", "cancel-wins"],
    ["pre-tool", "apply-wins"],
    ["end-of-request", "cancel-wins"],
    ["end-of-request", "apply-wins"],
  ] as const)(
    "Stop during editor hand-over (%s, %s) keeps writing in exactly one place",
    async (waitPoint, raceWinner) => {
      let clientRef: MindClient | null = null;
      const enteredAccept = gate();
      const allowEditorFinish = gate();
      const toolSettled = gate();
      const finishAct = gate();
      let seenAbort = false;

      const editor: OpenNoteEditor = {
        async prepareWrite() {
          return { open: true, busy: false, token: `tok-${randomUUID()}` };
        },
        async acceptInEditor(
          input: OpenNoteAcceptInput,
          signal?: AbortSignal,
        ): Promise<OpenNoteAcceptResult> {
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
          if (raceWinner === "apply-wins" || !signal?.aborted) {
            if (clientRef) await applyStagedInEditor(clientRef, input.request);
            return "applied";
          }
          return "changed";
        },
      };

      const opening = "Opening line.";
      const writing = `Stopped during hand-over (${waitPoint}, ${raceWinner}).`;
      let aiMindId = "";

      const env = await setupEnv(
        async (agent, request) => {
          const created = await createAiOwnedNote(
            env.core,
            agent,
            env.folder.id,
            `Stop ${waitPoint} ${raceWinner}`,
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
        },
        { openNoteEditor: editor },
      );

      const hostMind = await env.core.createMind({ title: "Host" });
      const notice = translate("en", "agents.propose.replyFallbackOther");
      const end = await askAndWait(
        env.core,
        { mindId: hostMind.id, pairingId: env.pairing.id, words: "Write." },
        async (started) => {
          await enteredAccept.at;
          await env.core.stopInNote(started.conversationId);
          allowEditorFinish.open();
          if (waitPoint === "pre-tool") {
            await toolSettled.at;
            finishAct.open();
          }
        },
      );

      expect(seenAbort).toBe(true);
      expect(end.state).toBe("stopped");
      expect(end.reply).not.toContain(notice);
      expect(await countPendingProposals(env.core, aiMindId)).toBe(0);
      if (raceWinner === "apply-wins") {
        expect(await readNoteTextblocks(env.core, aiMindId)).toEqual([
          `Stop ${waitPoint} ${raceWinner}`,
          opening,
          writing,
        ]);
        expect(end.reply).toBe("");
      } else {
        expect(await readNoteTextblocks(env.core, aiMindId)).toEqual([
          `Stop ${waitPoint} ${raceWinner}`,
          opening,
        ]);
        expect(end.reply).toBe(writing);
      }
    },
  );

  // protects=when an answered progress event fires during active writing with a queued follow-up and a held editor landing times out at 8 s, the pending turn waits for reconciliation so the saved reply keeps the notice and writing as copy text; fails_when=pending turn closes before reconcileAndClearLandings records fallback text, saving an empty reply
  it("answered during active writing with queued follow-up: pending turn waits for editor reconciliation before saving reply", async () => {
    let clientRef: MindClient | null = null;
    const midWrite = gate();
    const secondQueued = gate();
    const enteredAccept = gate();
    const readyToReturnSecond = gate();
    const runReturned = gate();
    let secondTurnId = "";
    let seenAbort = false;

    const editor: OpenNoteEditor = {
      async prepareWrite() {
        return { open: true, busy: false, token: `tok-${randomUUID()}` };
      },
      async acceptInEditor(input, signal) {
        enteredAccept.reached();
        await new Promise<void>((resolve) => {
          if (signal?.aborted) {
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
        });
        if (signal?.aborted) return "changed";
        if (clientRef) await applyStagedInEditor(clientRef, input.request);
        return "applied";
      },
    };

    const opening = "Opening line.";
    const writing = "Queued-turn writing held in editor past drain timeout.";
    let aiMindId = "";

    const env = await setupEnv(
      async (agent, request) => {
        request.own?.meanwhile?.(
          (id) => {
            secondTurnId = id;
            secondQueued.reached();
          },
          () => false,
        );
        const created = await createAiOwnedNote(
          env.core,
          agent,
          env.folder.id,
          "Answered reconcile order",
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
        midWrite.reached();
        await secondQueued.at;

        request.progress?.({
          kind: "answered",
          end: { kind: "finished", reply: writing },
        });
        await enteredAccept.at;
        request.progress?.({ kind: "taken", id: secondTurnId });
        await readyToReturnSecond.shut;
        return { kind: "finished", reply: "Follow-up answered." };
      },
      { openNoteEditor: editor, onRunFinally: () => runReturned.reached() },
    );

    const hostMind = await env.core.createMind({ title: "Host", folderId: env.folder.id });
    const notice = translate("en", "agents.propose.replyFallbackOther");
    const landedEvents = new Map<string, NoteTurnEvent>();
    let resolveBoth!: () => void;
    const bothDone = new Promise<void>((resolve) => {
      resolveBoth = resolve;
    });
    const off = env.core.on("agents.noteTurn", (ev) => {
      if (ev.state === "landed" || ev.state === "failed" || ev.state === "stopped") {
        landedEvents.set(ev.turnId, ev);
        if (landedEvents.size >= 2) resolveBoth();
      }
    });

    try {
      const first = await env.core.askInNote({
        mindId: hostMind.id,
        pairingId: env.pairing.id,
        words: "Write the first paragraph.",
      });
      if (first.kind !== "started") throw new Error(`Expected started, got ${first.kind}`);
      await midWrite.at;

      const second = await env.core.askInNote({
        mindId: hostMind.id,
        pairingId: env.pairing.id,
        conversationId: first.conversationId,
        words: "Quick follow-up.",
      });
      if (second.kind !== "sent") throw new Error(`Expected sent, got ${second.kind}`);
      await env.core.sendNowInNote(second.conversationId, second.turnId);

      await secondQueued.at;
      await enteredAccept.at;
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      readyToReturnSecond.open();
      await runReturned.at;
      await nextImmediate();
      await vi.advanceTimersByTimeAsync(LANDING_DRAIN_MS);
      vi.useRealTimers();

      await bothDone;
      env.rethrowActError();

      expect(seenAbort).toBe(true);
      const firstEvent = landedEvents.get(first.turnId);
      const secondEvent = landedEvents.get(second.turnId);
      expect(firstEvent?.reply).toBe(`${notice}\n\n${writing}`);
      expect(secondEvent?.reply).toBe("Follow-up answered.");

      const saved = await env.core.noteConversation(first.conversationId);
      const savedFirst = saved.find((each) => each.id === first.turnId);
      const savedSecond = saved.find((each) => each.id === second.turnId);
      expect(savedFirst?.reply).toBe(`${notice}\n\n${writing}`);
      expect(savedSecond?.reply).toBe("Follow-up answered.");
      expect(await readNoteTextblocks(env.core, aiMindId)).toEqual([
        "Answered reconcile order",
        opening,
      ]);
      expect(await countPendingProposals(env.core, aiMindId)).toBe(0);
    } finally {
      vi.useRealTimers();
      off();
    }
  });

  // protects=a normal successful editor landing on an answered turn with a queued follow-up still closes immediately before the follow-up finishes, with writing only in the Note; fails_when=reconciliation gating delays normal successful landings
  it("answered during active writing with queued follow-up: normal successful editor landing closes immediately without waiting for run end", async () => {
    let clientRef: MindClient | null = null;
    const midWrite = gate();
    const secondQueued = gate();
    const allowSecondFinish = gate();
    let secondTurnId = "";

    const editor: OpenNoteEditor = {
      async prepareWrite() {
        return { open: true, busy: false, token: `tok-${randomUUID()}` };
      },
      async acceptInEditor(input) {
        if (clientRef) await applyStagedInEditor(clientRef, input.request);
        return "applied";
      },
    };

    const opening = "Opening line.";
    const writing = "Normal landing closes right away.";
    let aiMindId = "";

    const env = await setupEnv(
      async (agent, request) => {
        request.own?.meanwhile?.(
          (id) => {
            secondTurnId = id;
            secondQueued.reached();
          },
          () => false,
        );
        const created = await createAiOwnedNote(
          env.core,
          agent,
          env.folder.id,
          "Normal immediate close",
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
        midWrite.reached();
        await secondQueued.at;

        request.progress?.({
          kind: "answered",
          end: { kind: "finished", reply: writing },
        });
        request.progress?.({ kind: "taken", id: secondTurnId });
        await allowSecondFinish.shut;
        return { kind: "finished", reply: "Second done." };
      },
      { openNoteEditor: editor },
    );

    const hostMind = await env.core.createMind({ title: "Host", folderId: env.folder.id });
    const firstDone = gate();
    const secondDone = gate();
    const ended = new Map<string, NoteTurnEvent>();
    let firstTurnId = "";
    let queuedTurnId = "";
    const off = env.core.on("agents.noteTurn", (ev) => {
      if (ev.state === "landed" || ev.state === "failed" || ev.state === "stopped") {
        ended.set(ev.turnId, ev);
        if (ev.turnId === firstTurnId) firstDone.reached();
        if (ev.turnId === queuedTurnId) secondDone.reached();
      }
    });

    try {
      const first = await env.core.askInNote({
        mindId: hostMind.id,
        pairingId: env.pairing.id,
        words: "Write now.",
      });
      if (first.kind !== "started") throw new Error(`Expected started, got ${first.kind}`);
      firstTurnId = first.turnId;
      await midWrite.at;

      const second = await env.core.askInNote({
        mindId: hostMind.id,
        pairingId: env.pairing.id,
        conversationId: first.conversationId,
        words: "Wait on me.",
      });
      if (second.kind !== "sent") throw new Error(`Expected sent, got ${second.kind}`);
      queuedTurnId = second.turnId;
      await env.core.sendNowInNote(second.conversationId, second.turnId);

      // Turn 1 must finish and persist while Turn 2 is still running (before allowSecondFinish opens).
      await firstDone.at;
      expect(ended.get(first.turnId)?.state).toBe("landed");
      expect(ended.get(first.turnId)?.reply).toBe("");
      expect(ended.has(second.turnId)).toBe(false);

      allowSecondFinish.open();
      await secondDone.at;
      env.rethrowActError();

      expect(ended.get(second.turnId)?.reply).toBe("Second done.");
      expect(await readNoteTextblocks(env.core, aiMindId)).toEqual([
        "Normal immediate close",
        opening,
        writing,
      ]);
      expect(await countPendingProposals(env.core, aiMindId)).toBe(0);
    } finally {
      off();
    }
  });

  // protects=on Stop or lost access during a held editor landing on an answered turn with a queued follow-up, Stop keeps stopped text without a notice and lost access discards cleanly; fails_when=Stop drops stopped text or lost access leaks copy text
  it.each(["stop", "lost"] as const)(
    "answered during active writing with queued follow-up: %s reconciles held editor landing cleanly",
    async (kind) => {
      let clientRef: MindClient | null = null;
      const midWrite = gate();
      const secondQueued = gate();
      const enteredAccept = gate();
      const secondTaken = gate();
      const allowSecondReturn = gate();
      let secondTurnId = "";
      let seenAbort = false;

      const editor: OpenNoteEditor = {
        async prepareWrite() {
          return { open: true, busy: false, token: `tok-${randomUUID()}` };
        },
        async acceptInEditor(input, signal) {
          enteredAccept.reached();
          await new Promise<void>((resolve) => {
            if (signal?.aborted) {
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
          });
          if (signal?.aborted) return "changed";
          if (clientRef) await applyStagedInEditor(clientRef, input.request);
          return "applied";
        },
      };

      const opening = "Opening line.";
      const writing = `Queued-turn writing on ${kind}.`;
      let aiMindId = "";

      const env = await setupEnv(
        async (agent, request) => {
          request.own?.meanwhile?.(
            (id) => {
              secondTurnId = id;
              secondQueued.reached();
            },
            () => false,
          );
          const created = await createAiOwnedNote(
            env.core,
            agent,
            env.folder.id,
            `Queued ${kind}`,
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
          midWrite.reached();
          await secondQueued.at;

          request.progress?.({
            kind: "answered",
            end: { kind: "finished", reply: writing },
          });
          await enteredAccept.at;
          request.progress?.({ kind: "taken", id: secondTurnId });
          secondTaken.reached();
          await new Promise<void>((resolve) => {
            if (request.signal?.aborted) {
              resolve();
              return;
            }
            request.signal?.addEventListener("abort", () => resolve(), { once: true });
            void allowSecondReturn.shut.then(resolve);
          });
          return { kind: "finished", reply: "" };
        },
        { openNoteEditor: editor },
      );

      const hostMind = await env.core.createMind({ title: "Host", folderId: env.folder.id });
      const notice = translate("en", "agents.propose.replyFallbackOther");
      const landedEvents = new Map<string, NoteTurnEvent>();
      let resolveBoth!: () => void;
      const bothDone = new Promise<void>((resolve) => {
        resolveBoth = resolve;
      });
      const off = env.core.on("agents.noteTurn", (ev) => {
        if (ev.state === "landed" || ev.state === "failed" || ev.state === "stopped") {
          landedEvents.set(ev.turnId, ev);
          if (landedEvents.size >= 2) resolveBoth();
        }
      });

      try {
        const first = await env.core.askInNote({
          mindId: hostMind.id,
          pairingId: env.pairing.id,
          words: "Write first.",
        });
        if (first.kind !== "started") throw new Error(`Expected started, got ${first.kind}`);
        await midWrite.at;

        const second = await env.core.askInNote({
          mindId: hostMind.id,
          pairingId: env.pairing.id,
          conversationId: first.conversationId,
          words: "Follow-up.",
        });
        if (second.kind !== "sent") throw new Error(`Expected sent, got ${second.kind}`);
        await env.core.sendNowInNote(second.conversationId, second.turnId);
        await secondTaken.at;

        if (kind === "stop") {
          await env.core.stopInNote(first.conversationId);
        } else {
          await env.core.updateAgent(env.pairing.id, { folderIds: [] });
        }
        allowSecondReturn.open();
        await bothDone;
        env.rethrowActError();

        expect(seenAbort).toBe(true);
        const saved = await env.core.noteConversation(first.conversationId);
        const savedFirst = saved.find((each) => each.id === first.turnId);
        expect(savedFirst?.reply).not.toContain(notice);
        expect(await readNoteTextblocks(env.core, aiMindId)).toEqual([`Queued ${kind}`, opening]);
        expect(await countPendingProposals(env.core, aiMindId)).toBe(0);
        if (kind === "stop") {
          expect(landedEvents.get(first.turnId)?.state).toBe("stopped");
          expect(savedFirst?.reply).toBe(writing);
        } else {
          expect(landedEvents.get(first.turnId)?.state).toBe("failed");
          expect(savedFirst?.reply).toBe("");
        }
      } finally {
        off();
      }
    },
  );

  // protects=with conversation-files switch off, propose_changes still lands through openNoteEditor unchanged with no signal interference; fails_when=switch-off path changes behaviour
  it("switch off: unchanged (start_writing absent, propose_changes applies through openNoteEditor)", async () => {
    let clientRef: MindClient | null = null;
    let receivedSignal: AbortSignal | undefined;
    const editor: OpenNoteEditor = {
      async prepareWrite() {
        return { open: true, busy: false, token: `tok-${randomUUID()}` };
      },
      async acceptInEditor(input, signal) {
        receivedSignal = signal;
        if (clientRef) await applyStagedInEditor(clientRef, input.request);
        return "applied";
      },
    };
    const opening = "Switch off line.";
    const added = "Added via propose_changes.";
    let aiMindId = "";

    const env = await setupEnv(
      async (agent) => {
        const created = await createAiOwnedNote(
          env.core,
          agent,
          env.folder.id,
          "Switch off",
          opening,
        );
        aiMindId = created.mindId;
        clientRef = created.client;
        structured(
          await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId: aiMindId,
              version: created.version,
              changes: [{ paragraph: "¶end+", text: added }],
            },
          }),
        );
        return { kind: "finished", reply: "Added one paragraph." };
      },
      { openNoteEditor: editor, conversationFiles: false },
    );

    const hostMind = await env.core.createMind({ title: "Host" });
    const end = await askAndWait(env.core, {
      mindId: hostMind.id,
      pairingId: env.pairing.id,
      words: "Add one paragraph.",
    });
    expect(receivedSignal).toBeUndefined();
    expect(end.state).toBe("landed");
    expect(end.reply).toBe("Added one paragraph.");
    expect(await readNoteTextblocks(env.core, aiMindId)).toEqual(["Switch off", opening, added]);
  });
});
