import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import * as Y from "yjs";
import type { OwnAiRunner } from "../../src/core/adapters";
import { createElement } from "../../src/core/answers/blocks";
import {
  type AgentNoteChange,
  ALL_SHARED_ID,
  BLOCK_ID_ATTRIBUTE,
  GENERATED_MARK,
  INCLUDE_IN_CONTEXT_ATTRIBUTE,
  MIND_CONTENT_FIELD,
  type MindUpdate,
  type NoteSelectionBlock,
  type NoteTurnEvent,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
} from "../../src/core/api";
import { blockProposal, setProposal } from "../../src/core/proposals/write";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { agentOwnChangeRequestId } from "../../src/shared/agentOwnChanges";
import { translate } from "../../src/shared/i18n";
import {
  outOfDateProposals,
  pendingProposals,
  proposalRequestOf,
  recordedTarget,
  recordProposalRequest,
  resolveProposals,
} from "../../src/shared/proposals";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { createSourceFolder } from "../helpers/documents";

interface AgentToolResult {
  isError?: boolean;
  structuredContent?: unknown;
  content?: { text?: string }[];
}

interface Agent {
  callTool(params: { name: string; arguments: Record<string, unknown> }): Promise<AgentToolResult>;
  close?(): Promise<void>;
}

type RunRequest = Parameters<OwnAiRunner["run"]>[0];
type RunEnd = Awaited<ReturnType<OwnAiRunner["run"]>>;

const AT = "2026-12-28T10:00:00.000Z";

function statusOf(result: AgentToolResult | null): string | undefined {
  expect(result?.isError ?? false, result?.content?.[0]?.text).toBe(false);
  return (result?.structuredContent as { status?: string } | undefined)?.status;
}

function whyOf(result: AgentToolResult | null): string | undefined {
  expect(result?.isError ?? false, result?.content?.[0]?.text).toBe(false);
  return (result?.structuredContent as { why?: string } | undefined)?.why;
}

function refusalText(result: AgentToolResult | null): string {
  expect(result?.isError).toBe(true);
  return result?.content?.[0]?.text ?? "";
}

async function mindStateOf(
  core: { openMind(id: string): Promise<{ state: Uint8Array }> },
  mindId: string,
): Promise<Uint8Array> {
  return (await core.openMind(mindId)).state;
}

function readDocOf(state: Uint8Array): { doc: Y.Doc; blocks: Y.XmlFragment } {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  return { doc, blocks: doc.getXmlFragment(MIND_CONTENT_FIELD) };
}

function paragraphTexts(blocks: Y.XmlFragment): string[] {
  const out: string[] = [];
  for (const child of blocks.toArray()) {
    if (!(child instanceof Y.XmlElement)) continue;
    let text = "";
    for (const part of child.toArray()) {
      if (part instanceof Y.XmlText) {
        for (const run of part.toDelta() as { insert: unknown }[]) {
          if (typeof run.insert === "string") text += run.insert;
        }
      }
    }
    out.push(text);
  }
  return out;
}

function makeInlineRewriteDoc(
  paragraphs: readonly (
    | { id: string; plain: string }
    | {
        id: string;
        oldText: string;
        newText: string;
        propId: string;
        requestId: string;
        agent?: string;
        pairingId?: string;
        prefix?: string;
        userTypedInInsert?: string;
        splitPlainTyped?: string;
      }
  )[],
): Uint8Array {
  const doc = new Y.Doc();
  const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
  doc.transact(() => {
    for (const spec of paragraphs) {
      const p = new Y.XmlElement("paragraph");
      p.setAttribute(BLOCK_ID_ATTRIBUTE, spec.id);
      blocks.insert(blocks.length, [p]);
      const text = new Y.XmlText();
      p.insert(0, [text]);
      if ("plain" in spec) {
        text.insert(0, spec.plain);
        continue;
      }
      const prefix = spec.prefix ?? "";
      const target = recordedTarget(`${prefix}${spec.oldText}`);
      if (prefix !== "") text.insert(text.length, prefix);
      text.insert(text.length, spec.oldText, {
        [PROPOSAL_DELETE_MARK]: { id: spec.propId, request: spec.requestId, target },
      });
      if (spec.splitPlainTyped !== undefined) {
        const half = Math.max(1, Math.floor(spec.newText.length / 2));
        text.insert(text.length, spec.newText.slice(0, half), {
          [PROPOSAL_INSERT_MARK]: { id: spec.propId, request: spec.requestId },
          [GENERATED_MARK]: {},
        });
        text.insert(text.length, spec.splitPlainTyped, {
          [PROPOSAL_INSERT_MARK]: null,
          [GENERATED_MARK]: null,
        });
        text.insert(text.length, spec.newText.slice(half), {
          [PROPOSAL_INSERT_MARK]: { id: spec.propId, request: spec.requestId },
          [GENERATED_MARK]: {},
        });
      } else {
        text.insert(text.length, spec.newText, {
          [PROPOSAL_INSERT_MARK]: { id: spec.propId, request: spec.requestId },
          [GENERATED_MARK]: {},
        });
        if (spec.userTypedInInsert !== undefined) {
          text.insert(text.length, spec.userTypedInInsert, {
            [PROPOSAL_INSERT_MARK]: { id: spec.propId, request: spec.requestId },
            [GENERATED_MARK]: null,
          });
        }
      }
      recordProposalRequest(doc, spec.requestId, {
        source: "outside-agent",
        agent: spec.agent ?? "Claude Code",
        pairingId: spec.pairingId ?? "p1",
        createdAt: AT,
      });
    }
  });
  const update = Y.encodeStateAsUpdate(doc);
  doc.destroy();
  return update;
}

async function setupCore(act: (agent: Agent, request: RunRequest) => Promise<RunEnd>) {
  await buildAgentShim();
  const conversationsDir = await createSourceFolder();
  const folderFor = async (key: string) => {
    const dir = join(conversationsDir, key);
    await mkdir(dir, { recursive: true });
    return dir;
  };
  const runner: OwnAiRunner = {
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
      ownAi: runner,
      conversationFilesStore: store,
    },
    { modelSetUp: false },
  );
  onTestFinished(() => core.close());
  await core.setAgentsEnabled(true);
  const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
  const { pairing } = await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [ALL_SHARED_ID],
    propose: true,
  });
  core.on("consent.requested", (req) => {
    void core.respondToConsent(req.requestId, true);
  });
  const noteChanged: AgentNoteChange[] = [];
  core.on("agents.noteChanged", (change) => noteChanged.push(change));
  const ownSteps: string[] = [];
  core.on("mind.update", (update: MindUpdate) => {
    if (
      update.cause?.requestId === agentOwnChangeRequestId(update.mindId) &&
      update.cause.request
    ) {
      ownSteps.push(update.cause.request);
    }
  });
  const mind = await core.createMind({ title: "Quarterly memo", folderId: folder.id });

  const askAndWait = async (input: {
    mindId?: string;
    pairingId?: string;
    words: string;
    quote: string;
    selection?: readonly NoteSelectionBlock[];
  }): Promise<{ conversationId: string; turnId: string; ended: NoteTurnEvent }> => {
    const targetMindId = input.mindId ?? mind.id;
    let resolveEnded: (ev: NoteTurnEvent) => void = () => undefined;
    const endedPromise = new Promise<NoteTurnEvent>((resolve) => {
      resolveEnded = resolve;
    });
    let expectedTurnId: string | null = null;
    const stop = core.on("agents.noteTurn", (ev) => {
      if (
        expectedTurnId !== null &&
        ev.turnId === expectedTurnId &&
        (ev.state === "landed" || ev.state === "failed" || ev.state === "stopped")
      ) {
        stop();
        resolveEnded(ev);
      }
    });
    const started = await core.askInNote({
      mindId: targetMindId,
      pairingId: input.pairingId ?? pairing.id,
      words: input.words,
      quote: input.quote,
      ...(input.selection && input.selection.length > 0 && { selection: [...input.selection] }),
    });
    if (started.kind !== "started" && started.kind !== "sent") {
      throw new Error(`Expected started or sent turn, got ${started.kind}`);
    }
    expectedTurnId = started.turnId;
    const ended = await endedPromise;
    return { conversationId: started.conversationId, turnId: started.turnId, ended };
  };

  return { core, folder, mind, pairing, noteChanged, ownSteps, askAndWait };
}

describe("Selection-scoped revision of waiting changes through core public API", () => {
  it("revises a selected waiting rewrite while staying waiting, supports Undo back to the first suggestion, Reject to old words, and Accept to newest words, and is not a card follow-up", async () => {
    const OLD = "Revenue for the quarter was about $40 million.";
    const FIRST = "Revenue for the quarter reached $48.2 million, up 11.5% on the year before.";
    const REVISED = "Q3 revenue reached $48.2 million, up 11.5% year on year.";
    let seenPrompt = "";
    let proposeResult: AgentToolResult | null = null;

    const { core, mind, noteChanged, ownSteps, askAndWait } = await setupCore(
      async (agent, request) => {
        seenPrompt = request.prompt;
        const read = await agent.callTool({
          name: "read_mind",
          arguments: { mindId: mind.id, named: true },
        });
        const { version, markdown } = read.structuredContent as {
          version: string;
          markdown: string;
        };
        expect(markdown).toContain(OLD);
        proposeResult = await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: mind.id,
            version,
            changes: [{ paragraph: "¶1", text: REVISED }],
          },
        });
        return { kind: "finished", reply: "Shortened the suggested rewrite." };
      },
    );

    await core.applyMindUpdate(
      mind.id,
      makeInlineRewriteDoc([
        { id: "blk-1", oldText: OLD, newText: FIRST, propId: "prop-1", requestId: "req-1" },
      ]),
    );

    const { conversationId, ended } = await askAndWait({
      words: "Make this shorter",
      quote: FIRST,
      selection: [{ blockId: "blk-1", before: "", after: "" }],
    });

    // Item A/3 wording + waiting note, and NOT a card follow-up.
    expect(seenPrompt).toContain(
      "If they ask for a change, change only those words, unless they ask for more: send their paragraph whole, with its other sentences word for word.\nIf they ask a question, answer it and leave the note as it is.",
    );
    expect(seenPrompt).toContain(
      `This is a suggestion the User hasn't accepted yet, and it is what they see in the note: the paragraph now reads “${FIRST}”. Reading the note still gives the words it replaces: “${OLD}”. Answer about the words they see, not the replaced ones.`,
    );
    expect(seenPrompt).not.toContain("Change this proposed edit");
    expect(ended.state).toBe("landed");
    expect(ended.applied).toEqual([]);
    expect(ended.waiting.length).toBeGreaterThan(0);
    expect(noteChanged).toEqual([]);

    const turns = await core.noteConversation(conversationId);
    expect(turns).toHaveLength(1);
    expect(turns[0]?.reviseProposal).toBeUndefined();
    expect(turns[0]?.composed).toBeUndefined();
    expect(turns[0]?.request).toBe("Make this shorter");

    expect(statusOf(proposeResult)).toBe("waiting");
    expect(whyOf(proposeResult)).toBe(translate("en", "agents.propose.revisesWaiting"));
    expect(whyOf(proposeResult)).not.toBe(translate("en", "agents.propose.outsideSelection"));

    // Revised waiting state: outOfDate is 0, Reject gives OLD, Accept gives REVISED.
    const revisedBytes = await mindStateOf(core, mind.id);
    const { doc: revisedDoc, blocks: revisedBlocks } = readDocOf(revisedBytes);
    expect(outOfDateProposals(revisedBlocks).size).toBe(0);
    const waitingAfter = pendingProposals(revisedBlocks);
    expect(waitingAfter).toHaveLength(1);
    const madeAfter = waitingAfter[0]
      ? proposalRequestOf(revisedDoc, waitingAfter[0].request)
      : null;
    expect(madeAfter?.source === "outside-agent" ? madeAfter.requested : undefined).toBeUndefined();
    revisedDoc.destroy();

    const { doc: rejDoc, blocks: rejBlocks } = readDocOf(revisedBytes);
    rejDoc.transact(() => resolveProposals(rejBlocks, () => true, "reject"));
    expect(paragraphTexts(rejBlocks)).toEqual([OLD]);
    rejDoc.destroy();

    const { doc: accDoc, blocks: accBlocks } = readDocOf(revisedBytes);
    accDoc.transact(() => resolveProposals(accBlocks, () => true, "accept"));
    expect(paragraphTexts(accBlocks)).toEqual([REVISED]);
    accDoc.destroy();

    // Undo takes the revision back to the FIRST suggestion (including request metadata).
    expect(ownSteps).toHaveLength(1);
    expect(await core.undoAgentChange(ownSteps[0] ?? "")).toBe("done");
    const undoneBytes = await mindStateOf(core, mind.id);
    const { doc: undoneDoc, blocks: undoneBlocks } = readDocOf(undoneBytes);
    const waitingUndone = pendingProposals(undoneBlocks);
    expect(waitingUndone).toHaveLength(1);
    expect(waitingUndone[0]).toMatchObject({ id: "prop-1", request: "req-1" });
    expect(proposalRequestOf(undoneDoc, "req-1")).toMatchObject({
      source: "outside-agent",
      agent: "Claude Code",
    });
    undoneDoc.transact(() => resolveProposals(undoneBlocks, () => true, "accept"));
    expect(paragraphTexts(undoneBlocks)).toEqual([FIRST]);
    undoneDoc.destroy();
  });

  it("stays waiting even on an AI-written Note (never applies a waiting revision at once)", async () => {
    const OLD = "Draft revenue was about $40 million.";
    const FIRST = "Draft revenue reached $48.2 million.";
    const REVISED = "Draft revenue hit $48.2M.";
    let aiMindId = "";
    let proposeResult: AgentToolResult | null = null;
    let phase: "create" | "revise" = "create";

    const { core, folder, mind, noteChanged, askAndWait } = await setupCore(async (agent) => {
      if (phase === "create") {
        const created = await agent.callTool({
          name: "create_mind",
          arguments: { title: "AI Note", folderId: folder.id, markdown: OLD },
        });
        aiMindId = (created.structuredContent as { mindId: string }).mindId;
        return { kind: "finished", reply: "Created." };
      }
      const read = await agent.callTool({
        name: "read_mind",
        arguments: { mindId: aiMindId, named: true },
      });
      const { version } = read.structuredContent as { version: string };
      proposeResult = await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: aiMindId,
          version,
          changes: [{ paragraph: "¶1", text: REVISED }],
        },
      });
      return { kind: "finished", reply: "Revised." };
    });

    await askAndWait({ words: "Create a note", quote: "" });
    expect(aiMindId).not.toBe("");
    expect(aiMindId).not.toBe(mind.id);
    noteChanged.length = 0;

    // Replace the AI Note's body with an inline waiting rewrite.
    const { doc, blocks } = readDocOf(await mindStateOf(core, aiMindId));
    let targetBlockId = "";
    const diffDoc = new Y.Doc();
    Y.applyUpdate(diffDoc, Y.encodeStateAsUpdate(doc));
    const sv = Y.encodeStateVector(doc);
    diffDoc.transact(() => {
      const p = diffDoc
        .getXmlFragment(MIND_CONTENT_FIELD)
        .toArray()
        .find(
          (each): each is Y.XmlElement =>
            each instanceof Y.XmlElement && each.nodeName === "paragraph",
        );
      if (!p) throw new Error("Expected paragraph in AI-written Note");
      targetBlockId = String(p.getAttribute(BLOCK_ID_ATTRIBUTE));
      const t = p.get(0) as Y.XmlText;
      const oldLen = t.length;
      t.format(0, oldLen, {
        [PROPOSAL_DELETE_MARK]: {
          id: "prop-ai-1",
          request: "req-ai-1",
          target: recordedTarget(OLD),
        },
      });
      t.insert(oldLen, FIRST, {
        [PROPOSAL_DELETE_MARK]: null,
        [PROPOSAL_INSERT_MARK]: { id: "prop-ai-1", request: "req-ai-1" },
        [GENERATED_MARK]: {},
      });
      recordProposalRequest(diffDoc, "req-ai-1", {
        source: "outside-agent",
        agent: "Claude Code",
        pairingId: "p1",
        createdAt: AT,
      });
    });
    await core.applyMindUpdate(aiMindId, Y.encodeStateAsUpdate(diffDoc, sv));
    doc.destroy();
    diffDoc.destroy();
    void blocks;

    phase = "revise";
    await askAndWait({
      mindId: aiMindId,
      words: "Make this shorter",
      quote: FIRST,
      selection: [{ blockId: targetBlockId, before: "", after: "" }],
    });

    expect(statusOf(proposeResult)).toBe("waiting");
    expect(noteChanged).toEqual([]);
    const { doc: afterDoc, blocks: afterBlocks } = readDocOf(await mindStateOf(core, aiMindId));
    const waiting = pendingProposals(afterBlocks);
    expect(waiting).toHaveLength(1);
    const made = waiting[0] ? proposalRequestOf(afterDoc, waiting[0].request) : null;
    expect(made?.source === "outside-agent" ? made.requested : undefined).toBeUndefined();
    afterDoc.destroy();
  });

  it("revises only the waiting change touched by the selection and refuses an unselected neighbour even from the same request", async () => {
    const results: {
      neighbourRefusal: AgentToolResult | null;
      bothRefusal: AgentToolResult | null;
      selectedResult: AgentToolResult | null;
    } = { neighbourRefusal: null, bothRefusal: null, selectedResult: null };

    const { core, mind, askAndWait } = await setupCore(async (agent) => {
      const read = await agent.callTool({
        name: "read_mind",
        arguments: { mindId: mind.id, named: true },
      });
      const { version } = read.structuredContent as { version: string };
      results.neighbourRefusal = await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: mind.id,
          version,
          changes: [{ paragraph: "¶1", text: "Unselected neighbour rewrite." }],
        },
      });
      results.bothRefusal = await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: mind.id,
          version,
          changes: [
            { paragraph: "¶1", text: "Unselected neighbour rewrite." },
            { paragraph: "¶2", text: "Selected paragraph revised." },
          ],
        },
      });
      results.selectedResult = await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: mind.id,
          version,
          changes: [{ paragraph: "¶2", text: "Selected paragraph revised." }],
        },
      });
      return { kind: "finished", reply: "Revised paragraph 2 only." };
    });

    await core.applyMindUpdate(
      mind.id,
      makeInlineRewriteDoc([
        {
          id: "blk-1",
          oldText: "First old line.",
          newText: "First waiting line.",
          propId: "prop-1",
          requestId: "req-shared",
        },
        {
          id: "blk-2",
          oldText: "Second old line.",
          newText: "Second waiting line.",
          propId: "prop-2",
          requestId: "req-shared",
        },
      ]),
    );

    await askAndWait({
      words: "Revise the second paragraph",
      quote: "Second waiting line.",
      selection: [{ blockId: "blk-2", before: "", after: "" }],
    });

    expect(refusalText(results.neighbourRefusal)).toContain("¶1");
    expect(refusalText(results.bothRefusal)).toContain("¶1");
    expect(statusOf(results.selectedResult)).toBe("waiting");

    const { doc, blocks } = readDocOf(await mindStateOf(core, mind.id));
    const waiting = pendingProposals(blocks);
    expect(waiting.map((each) => each.id)).toContain("prop-1");
    expect(waiting.map((each) => each.id)).not.toContain("prop-2");
    doc.transact(() => resolveProposals(blocks, () => true, "accept"));
    expect(paragraphTexts(blocks)).toEqual(["First waiting line.", "Selected paragraph revised."]);
    doc.destroy();
  });

  it("handles a selection covering both ordinary text and a waiting rewrite: ordinary follows today's rule, waiting part may be revised", async () => {
    let phase: "ordinary-only" | "waiting-only" | "both" = "ordinary-only";
    let resultOrdinary: AgentToolResult | null = null;
    let resultWaiting: AgentToolResult | null = null;
    let resultBoth: AgentToolResult | null = null;

    const { core, mind, askAndWait } = await setupCore(async (agent) => {
      const read = await agent.callTool({
        name: "read_mind",
        arguments: { mindId: mind.id, named: true },
      });
      const { version } = read.structuredContent as { version: string };
      if (phase === "ordinary-only") {
        resultOrdinary = await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: mind.id,
            version,
            changes: [{ paragraph: "¶1", text: "Intro tightened." }],
          },
        });
      } else if (phase === "waiting-only") {
        resultWaiting = await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: mind.id,
            version,
            changes: [{ paragraph: "¶2", text: "Detail revised." }],
          },
        });
      } else {
        resultBoth = await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: mind.id,
            version,
            changes: [
              { paragraph: "¶1", text: "Intro both." },
              { paragraph: "¶2", text: "Detail both." },
            ],
          },
        });
      }
      return { kind: "finished", reply: "Done." };
    });

    await core.applyMindUpdate(
      mind.id,
      makeInlineRewriteDoc([
        { id: "blk-1", plain: "Intro paragraph." },
        {
          id: "blk-2",
          oldText: "Old detail line.",
          newText: "Waiting detail line.",
          propId: "prop-2",
          requestId: "req-2",
        },
      ]),
    );

    const mixedSelection: NoteSelectionBlock[] = [
      { blockId: "blk-1", before: "", after: "" },
      { blockId: "blk-2", before: "", after: "" },
    ];

    phase = "ordinary-only";
    await askAndWait({
      words: "Tighten the intro",
      quote: "Intro paragraph.\nWaiting detail line.",
      selection: mixedSelection,
    });
    expect(statusOf(resultOrdinary)).toBe("applied");

    // Reset the note for waiting-only and both checks.
    const {
      core: core2,
      mind: mind2,
      askAndWait: ask2,
    } = await setupCore(async (agent) => {
      const read = await agent.callTool({
        name: "read_mind",
        arguments: { mindId: mind2.id, named: true },
      });
      const { version } = read.structuredContent as { version: string };
      if (phase === "waiting-only") {
        resultWaiting = await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: mind2.id,
            version,
            changes: [{ paragraph: "¶2", text: "Detail revised." }],
          },
        });
      } else {
        resultBoth = await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: mind2.id,
            version,
            changes: [
              { paragraph: "¶1", text: "Intro both." },
              { paragraph: "¶2", text: "Detail both." },
            ],
          },
        });
      }
      return { kind: "finished", reply: "Done." };
    });

    await core2.applyMindUpdate(
      mind2.id,
      makeInlineRewriteDoc([
        { id: "blk-1", plain: "Intro paragraph." },
        {
          id: "blk-2",
          oldText: "Old detail line.",
          newText: "Waiting detail line.",
          propId: "prop-2",
          requestId: "req-2",
        },
      ]),
    );

    phase = "waiting-only";
    await ask2({
      words: "Revise detail",
      quote: "Intro paragraph.\nWaiting detail line.",
      selection: mixedSelection,
    });
    expect(statusOf(resultWaiting)).toBe("waiting");

    phase = "both";
    await ask2({
      words: "Revise both",
      quote: "Intro paragraph.\nDetail revised.",
      selection: mixedSelection,
    });
    expect(statusOf(resultBoth)).toBe("waiting");
    const { doc: bothDoc, blocks: bothBlocks } = readDocOf(await mindStateOf(core2, mind2.id));
    bothDoc.transact(() => resolveProposals(bothBlocks, () => true, "accept"));
    expect(paragraphTexts(bothBlocks)).toEqual(["Intro both.", "Detail both."]);
    bothDoc.destroy();
  });

  it("refuses revising when the User typed inside the suggestion, yet still answers a question about it", async () => {
    let mode: "question" | "revise" = "question";
    const box: { attempt: AgentToolResult | null } = { attempt: null };

    const { core, mind, askAndWait } = await setupCore(async (agent) => {
      if (mode === "question") {
        return { kind: "finished", reply: "That figure comes from Q3 filings." };
      }
      const read = await agent.callTool({
        name: "read_mind",
        arguments: { mindId: mind.id, named: true },
      });
      const { version } = read.structuredContent as { version: string };
      box.attempt = await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: mind.id,
          version,
          changes: [{ paragraph: "¶1", text: "Overwrite attempt." }],
        },
      });
      return { kind: "finished", reply: "Could not revise because it is waiting." };
    });

    // Inline suggestion where User typed inside the PROPOSAL_INSERT_MARK (no GENERATED_MARK).
    await core.applyMindUpdate(
      mind.id,
      makeInlineRewriteDoc([
        {
          id: "blk-1",
          oldText: "Old revenue.",
          newText: "New revenue $48.2M",
          userTypedInInsert: " (confirmed)",
          propId: "prop-typed-1",
          requestId: "req-typed-1",
        },
      ]),
    );

    const sel: NoteSelectionBlock[] = [{ blockId: "blk-1", before: "", after: "" }];

    mode = "question";
    const answered = await askAndWait({
      words: "Where does this number come from?",
      quote: "New revenue $48.2M (confirmed)",
      selection: sel,
    });
    expect(answered.ended.state).toBe("landed");
    expect(answered.ended.reply).toContain("Q3 filings");

    mode = "revise";
    await askAndWait({
      words: "Make this shorter",
      quote: "New revenue $48.2M (confirmed)",
      selection: sel,
    });
    expect(refusalText(box.attempt)).toContain("¶1");

    // Also verify plain User typing splitting PROPOSAL_INSERT_MARK (out-of-date inline proposal).
    const {
      core: core2,
      mind: mind2,
      askAndWait: ask2,
    } = await setupCore(async (agent) => {
      if (mode === "question") {
        return { kind: "finished", reply: "Answered despite split typing." };
      }
      const read = await agent.callTool({
        name: "read_mind",
        arguments: { mindId: mind2.id, named: true },
      });
      const { version } = read.structuredContent as { version: string };
      box.attempt = await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: mind2.id,
          version,
          changes: [{ paragraph: "¶1", text: "Overwrite split." }],
        },
      });
      return { kind: "finished", reply: "Refused." };
    });

    await core2.applyMindUpdate(
      mind2.id,
      makeInlineRewriteDoc([
        {
          id: "blk-1",
          oldText: "Old revenue.",
          newText: "New revenue $48.2M.",
          splitPlainTyped: " roughly ",
          propId: "prop-split-1",
          requestId: "req-split-1",
        },
      ]),
    );

    mode = "question";
    const answered2 = await ask2({
      words: "Is this accurate?",
      quote: "New reve roughly nue $48.2M.",
      selection: sel,
    });
    expect(answered2.ended.state).toBe("landed");
    expect(answered2.ended.reply).toContain("Answered despite split typing");

    mode = "revise";
    box.attempt = null;
    await ask2({
      words: "Make this shorter",
      quote: "New reve roughly nue $48.2M.",
      selection: sel,
    });
    expect(refusalText(box.attempt)).toContain("¶1");

    // Also verify an unkept block-level proposal (checklist rebuild with foreign client typing).
    const {
      core: core3,
      mind: mind3,
      askAndWait: ask3,
    } = await setupCore(async (agent) => {
      if (mode === "question") {
        return { kind: "finished", reply: "Checklist question answered." };
      }
      const read = await agent.callTool({
        name: "read_mind",
        arguments: { mindId: mind3.id, named: true },
      });
      const { version } = read.structuredContent as { version: string };
      box.attempt = await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: mind3.id,
          version,
          changes: [{ paragraph: "¶1", text: "- [ ] Revised task" }],
        },
      });
      return { kind: "finished", reply: "Refused." };
    });

    const doc3 = new Y.Doc();
    doc3.transact(() => {
      const blocks = doc3.getXmlFragment(MIND_CONTENT_FIELD);
      const delList = new Y.XmlElement("taskList");
      delList.setAttribute(BLOCK_ID_ATTRIBUTE, "list-del");
      setProposal(
        delList,
        blockProposal({ id: "prop-task", request: "req-task" }, "delete", "Old task"),
      );
      const delItem = createElement({
        type: "taskItem",
        attrs: { [BLOCK_ID_ATTRIBUTE]: "item-del", checked: false },
      });
      const delP = new Y.XmlElement("paragraph");
      delP.setAttribute(BLOCK_ID_ATTRIBUTE, "p-del");
      const delT = new Y.XmlText("Old task");
      delP.insert(0, [delT]);
      delItem.insert(0, [delP]);
      delList.insert(0, [delItem]);

      const insList = new Y.XmlElement("taskList");
      insList.setAttribute(BLOCK_ID_ATTRIBUTE, "list-ins");
      setProposal(
        insList,
        blockProposal({ id: "prop-task", request: "req-task" }, "insert", "Old task"),
      );
      const insItem = createElement({
        type: "taskItem",
        attrs: { [BLOCK_ID_ATTRIBUTE]: "item-ins", checked: false },
      });
      const insP = new Y.XmlElement("paragraph");
      insP.setAttribute(BLOCK_ID_ATTRIBUTE, "p-ins");
      const insT = new Y.XmlText();
      insT.insert(0, "New task", { [GENERATED_MARK]: {} });
      insP.insert(0, [insT]);
      insItem.insert(0, [insP]);
      insList.insert(0, [insItem]);

      blocks.insert(0, [delList, insList]);
      recordProposalRequest(doc3, "req-task", {
        source: "outside-agent",
        agent: "Claude Code",
        pairingId: "p1",
        createdAt: AT,
      });
    });
    // Foreign client (User window) types into the inserted checklist item.
    const foreign = new Y.Doc();
    Y.applyUpdate(foreign, Y.encodeStateAsUpdate(doc3));
    foreign.transact(() => {
      const insList = foreign.getXmlFragment(MIND_CONTENT_FIELD).get(1) as Y.XmlElement;
      const insP = (insList.get(0) as Y.XmlElement).get(0) as Y.XmlElement;
      const insT = insP.get(0) as Y.XmlText;
      insT.insert(insT.length, " + user note", { [GENERATED_MARK]: null });
    });
    await core3.applyMindUpdate(mind3.id, Y.encodeStateAsUpdate(foreign));
    doc3.destroy();
    foreign.destroy();

    mode = "question";
    const answered3 = await ask3({
      words: "What does this task mean?",
      quote: "New task + user note",
      selection: [{ blockId: "p-ins", before: "", after: "" }],
    });
    expect(answered3.ended.state).toBe("landed");
    expect(answered3.ended.reply).toContain("Checklist question answered");

    mode = "revise";
    box.attempt = null;
    await ask3({
      words: "Rewrite this task",
      quote: "New task + user note",
      selection: [{ blockId: "p-ins", before: "", after: "" }],
    });
    expect(refusalText(box.attempt)).toContain("¶1");
  });

  it("derives revision live when propose_changes runs: a change accepted meanwhile becomes an ordinary paragraph again", async () => {
    const OLD = "Original line.";
    const FIRST = "First waiting rewrite.";
    const NEXT = "Edited after accept.";
    let proposeResult: AgentToolResult | null = null;

    const { core, mind, askAndWait } = await setupCore(async (agent) => {
      // Accept the waiting proposal BEFORE calling read_mind / propose_changes.
      const beforeState = await mindStateOf(core, mind.id);
      const doc = new Y.Doc();
      Y.applyUpdate(doc, beforeState);
      const sv = Y.encodeStateVector(doc);
      doc.transact(() => {
        resolveProposals(doc.getXmlFragment(MIND_CONTENT_FIELD), () => true, "accept");
      });
      await core.applyMindUpdate(mind.id, Y.encodeStateAsUpdate(doc, sv));
      doc.destroy();

      const read = await agent.callTool({
        name: "read_mind",
        arguments: { mindId: mind.id, named: true },
      });
      const { version } = read.structuredContent as { version: string };
      proposeResult = await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: mind.id,
          version,
          changes: [{ paragraph: "¶1", text: NEXT }],
        },
      });
      return { kind: "finished", reply: "Updated the accepted paragraph." };
    });

    await core.applyMindUpdate(
      mind.id,
      makeInlineRewriteDoc([
        { id: "blk-1", oldText: OLD, newText: FIRST, propId: "prop-1", requestId: "req-1" },
      ]),
    );

    await askAndWait({
      words: "Tighten this",
      quote: FIRST,
      selection: [{ blockId: "blk-1", before: "", after: "" }],
    });

    // Treated as an ordinary paragraph inside the selection -> status is "applied"!
    expect(statusOf(proposeResult)).toBe("applied");
  });

  it("revises a waiting change made by another of the User's AIs and Undo restores that AI's first suggestion", async () => {
    const OLD = "Harbour depth is 10 metres.";
    const OTHER_AI_FIRST = "Harbour depth is 12.4 metres at mean high water.";
    const REVISED = "Harbour depth is 12.4m at high water.";
    let proposeResult: AgentToolResult | null = null;

    const { core, mind, ownSteps, askAndWait } = await setupCore(async (agent) => {
      const read = await agent.callTool({
        name: "read_mind",
        arguments: { mindId: mind.id, named: true },
      });
      const { version } = read.structuredContent as { version: string };
      proposeResult = await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: mind.id,
          version,
          changes: [{ paragraph: "¶1", text: REVISED }],
        },
      });
      return { kind: "finished", reply: "Shortened Codex's suggestion." };
    });

    const { pairing: otherPairing } = await core.connectAgent({
      name: "Codex",
      client: "codex",
      folderIds: [ALL_SHARED_ID],
      propose: true,
    });

    await core.applyMindUpdate(
      mind.id,
      makeInlineRewriteDoc([
        {
          id: "blk-1",
          oldText: OLD,
          newText: OTHER_AI_FIRST,
          propId: "prop-codex-1",
          requestId: "req-codex-1",
          agent: "Codex",
          pairingId: otherPairing.id,
        },
      ]),
    );

    await askAndWait({
      words: "Make this shorter",
      quote: OTHER_AI_FIRST,
      selection: [{ blockId: "blk-1", before: "", after: "" }],
    });

    expect(statusOf(proposeResult)).toBe("waiting");

    const revisedBytes = await mindStateOf(core, mind.id);
    const { doc: accDoc, blocks: accBlocks } = readDocOf(revisedBytes);
    accDoc.transact(() => resolveProposals(accBlocks, () => true, "accept"));
    expect(paragraphTexts(accBlocks)).toEqual([REVISED]);
    accDoc.destroy();

    const { doc: rejDoc, blocks: rejBlocks } = readDocOf(revisedBytes);
    rejDoc.transact(() => resolveProposals(rejBlocks, () => true, "reject"));
    expect(paragraphTexts(rejBlocks)).toEqual([OLD]);
    rejDoc.destroy();

    // Undo restores Codex's original waiting suggestion and author metadata.
    expect(ownSteps).toHaveLength(1);
    expect(await core.undoAgentChange(ownSteps[0] ?? "")).toBe("done");
    const { doc: undoDoc, blocks: undoBlocks } = readDocOf(await mindStateOf(core, mind.id));
    expect(pendingProposals(undoBlocks)[0]).toMatchObject({
      id: "prop-codex-1",
      request: "req-codex-1",
    });
    expect(proposalRequestOf(undoDoc, "req-codex-1")).toMatchObject({
      source: "outside-agent",
      agent: "Codex",
      pairingId: otherPairing.id,
    });
    undoDoc.destroy();
  });

  it.each([
    {
      language: "en" as const,
      s1: "Revenue for the quarter was about $40 million.",
      s2: "Cold-chain freight brought in $19.6 million.",
      shortS1: "Q3 revenue was about $40M.",
      sep: " ",
      otherPara: "Harbour fees stayed flat.",
      otherEdit: "Harbour fees rose slightly.",
    },
    {
      language: "zh-CN" as const,
      s1: "本季度营收约 4000 万元。",
      s2: "冷链货运收入 1960 万元。",
      shortS1: "本季度营收约四千万元。",
      sep: "",
      otherPara: "港口费用基本持平。",
      otherEdit: "港口费用略有上涨。",
    },
  ])(
    "reports dropped unselected sentences, allows a second call to restore them cleanly with Refuse and one Undo each ($language)",
    async ({ language, s1, s2, shortS1, sep, otherPara, otherEdit }) => {
      const FULL = `${s1}${sep}${s2}`;
      const RESTORED = `${shortS1}${sep}${s2}`;
      const box: {
        first: AgentToolResult | null;
        second: AgentToolResult | null;
        other: AgentToolResult | null;
      } = { first: null, second: null, other: null };

      const { core, mind, ownSteps, askAndWait } = await setupCore(async (agent) => {
        const read = await agent.callTool({
          name: "read_mind",
          arguments: { mindId: mind.id, named: true },
        });
        const { version: v1 } = read.structuredContent as { version: string };
        // Call 1: drops unselected sentence s2 -> waits with droppedOutsideSelection naming s2.
        box.first = await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: mind.id,
            version: v1,
            changes: [{ paragraph: "¶1", text: shortS1 }],
          },
        });
        const v2 = (box.first.structuredContent as { version: string }).version;
        // Call 2: sends ¶1 again whole, restoring s2 -> revises the waiting change cleanly.
        box.second = await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: mind.id,
            version: v2,
            changes: [{ paragraph: "¶1", text: RESTORED }],
          },
        });
        return { kind: "finished", reply: "Restored the unselected sentence." };
      });

      if (language !== "en") await core.updateSettings({ user: { language } });
      await core.applyMindUpdate(
        mind.id,
        makeInlineRewriteDoc([
          { id: "blk-1", plain: FULL },
          { id: "blk-2", plain: otherPara },
        ]),
      );

      await askAndWait({
        words: language === "en" ? "Make this shorter" : "写短一点",
        quote: s1,
        selection: [{ blockId: "blk-1", before: "", after: `${sep}${s2}` }],
      });

      expect(statusOf(box.first)).toBe("waiting");
      expect(whyOf(box.first)).toBe(
        translate(language, "agents.propose.droppedOutsideSelection", {
          quote: s2,
          paragraph: "¶1",
        }),
      );
      expect(whyOf(box.first)).not.toBe(translate(language, "agents.propose.outsideSelection"));

      expect(statusOf(box.second)).toBe("waiting");
      expect(whyOf(box.second)).toBe(translate(language, "agents.propose.revisesWaiting"));

      // One waiting change stays; Accept gives RESTORED, Refuse gives FULL.
      const finalBytes = await mindStateOf(core, mind.id);
      const { doc: checkDoc, blocks: checkBlocks } = readDocOf(finalBytes);
      const waiting = pendingProposals(checkBlocks);
      expect(new Set(waiting.map((each) => each.request)).size).toBe(1);
      checkDoc.destroy();

      const { doc: accDoc, blocks: accBlocks } = readDocOf(finalBytes);
      accDoc.transact(() => resolveProposals(accBlocks, () => true, "accept"));
      expect(paragraphTexts(accBlocks)).toEqual([RESTORED, otherPara]);
      accDoc.destroy();

      const { doc: rejDoc, blocks: rejBlocks } = readDocOf(finalBytes);
      rejDoc.transact(() => resolveProposals(rejBlocks, () => true, "reject"));
      expect(paragraphTexts(rejBlocks)).toEqual([FULL, otherPara]);
      rejDoc.destroy();

      // One Undo each: first Undo reverts Call 2 back to Call 1; second Undo reverts Call 1 to original.
      expect(ownSteps).toHaveLength(2);
      expect(await core.undoAgentChange(ownSteps[1] ?? "")).toBe("done");
      const { doc: afterUndo2, blocks: blocksUndo2 } = readDocOf(await mindStateOf(core, mind.id));
      afterUndo2.transact(() => resolveProposals(blocksUndo2, () => true, "accept"));
      expect(paragraphTexts(blocksUndo2)).toEqual([shortS1, otherPara]);
      afterUndo2.destroy();

      expect(await core.undoAgentChange(ownSteps[0] ?? "")).toBe("done");
      const { doc: afterUndo1, blocks: blocksUndo1 } = readDocOf(await mindStateOf(core, mind.id));
      expect(pendingProposals(blocksUndo1)).toEqual([]);
      expect(paragraphTexts(blocksUndo1)).toEqual([FULL, otherPara]);
      afterUndo1.destroy();

      // Ordinary change beyond the selection (editing an unselected paragraph) still carries outsideSelection.
      const {
        core: coreOther,
        mind: mindOther,
        askAndWait: askOther,
      } = await setupCore(async (agent) => {
        const read = await agent.callTool({
          name: "read_mind",
          arguments: { mindId: mindOther.id, named: true },
        });
        const { version } = read.structuredContent as { version: string };
        box.other = await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: mindOther.id,
            version,
            changes: [{ paragraph: "¶2", text: otherEdit }],
          },
        });
        return { kind: "finished", reply: "Edited paragraph 2." };
      });
      if (language !== "en") await coreOther.updateSettings({ user: { language } });
      await coreOther.applyMindUpdate(
        mindOther.id,
        makeInlineRewriteDoc([
          { id: "blk-1", plain: FULL },
          { id: "blk-2", plain: otherPara },
        ]),
      );
      await askOther({
        words: language === "en" ? "Edit this" : "改一下",
        quote: s1,
        selection: [{ blockId: "blk-1", before: "", after: `${sep}${s2}` }],
      });
      expect(statusOf(box.other)).toBe("waiting");
      expect(whyOf(box.other)).toBe(translate(language, "agents.propose.outsideSelection"));
    },
  );

  it("clips long dropped sentences, counts more missing and reworded sentences, and never names text of a left-out paragraph", async () => {
    const LONG_UNSELECTED =
      "Cold-chain freight across all twelve northern coastal terminals brought in $19.6 million during the third quarter after accounting for seasonal rebates and winter storage adjustments.";
    const SECOND_UNSELECTED = "Harbour fees rose 4% across all berths.";
    const THIRD_UNSELECTED = "Crew overtime fell by 9%.";
    const SELECTED = "Revenue was about $40 million.";
    const FULL = `${SELECTED} ${LONG_UNSELECTED} ${SECOND_UNSELECTED} ${THIRD_UNSELECTED}`;

    // 1. Multiple dropped sentences + clipping to ~120 chars.
    const box: {
      multi: AgentToolResult | null;
      reworded: AgentToolResult | null;
      leftOut: AgentToolResult | null;
    } = {
      multi: null,
      reworded: null,
      leftOut: null,
    };
    const { core, mind, askAndWait } = await setupCore(async (agent) => {
      const read = await agent.callTool({
        name: "read_mind",
        arguments: { mindId: mind.id, named: true },
      });
      const { version } = read.structuredContent as { version: string };
      box.multi = await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: mind.id,
          version,
          changes: [{ paragraph: "¶1", text: "Q3 revenue was $40M." }],
        },
      });
      return { kind: "finished", reply: "Shortened." };
    });
    await core.applyMindUpdate(mind.id, makeInlineRewriteDoc([{ id: "blk-1", plain: FULL }]));
    await askAndWait({
      words: "Shorten this",
      quote: SELECTED,
      selection: [
        {
          blockId: "blk-1",
          before: "",
          after: ` ${LONG_UNSELECTED} ${SECOND_UNSELECTED} ${THIRD_UNSELECTED}`,
        },
      ],
    });
    const multiWhy = whyOf(box.multi) ?? "";
    expect(multiWhy).toContain("and 2 more sentences");
    expect(multiWhy).toContain("…");
    expect(multiWhy).not.toContain("winter storage adjustments");
    expect(multiWhy).toContain("¶1");

    // 2. A sentence that is only reworded counts as gone.
    const {
      core: core2,
      mind: mind2,
      askAndWait: ask2,
    } = await setupCore(async (agent) => {
      const read = await agent.callTool({
        name: "read_mind",
        arguments: { mindId: mind2.id, named: true },
      });
      const { version } = read.structuredContent as { version: string };
      box.reworded = await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: mind2.id,
          version,
          changes: [
            {
              paragraph: "¶1",
              text: "Q3 revenue was $40M. Cold-chain freight earned $19.6 million.",
            },
          ],
        },
      });
      return { kind: "finished", reply: "Shortened." };
    });
    await core2.applyMindUpdate(
      mind2.id,
      makeInlineRewriteDoc([
        {
          id: "blk-1",
          plain: `${SELECTED} Cold-chain freight brought in $19.6 million.`,
        },
      ]),
    );
    await ask2({
      words: "Shorten this",
      quote: SELECTED,
      selection: [
        {
          blockId: "blk-1",
          before: "",
          after: " Cold-chain freight brought in $19.6 million.",
        },
      ],
    });
    expect(whyOf(box.reworded)).toBe(
      translate("en", "agents.propose.droppedOutsideSelection", {
        quote: "Cold-chain freight brought in $19.6 million.",
        paragraph: "¶1",
      }),
    );

    // 3. Left-out paragraph: nothing of its unselected words is ever named.
    const {
      core: core3,
      mind: mind3,
      askAndWait: ask3,
    } = await setupCore(async (agent) => {
      const read = await agent.callTool({
        name: "read_mind",
        arguments: { mindId: mind3.id, named: true },
      });
      const { version } = read.structuredContent as { version: string };
      box.leftOut = await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: mind3.id,
          version,
          changes: [
            { paragraph: "¶1", text: "Q3 revenue was $40M." },
            { paragraph: "¶2", text: "Public footnote updated." },
          ],
        },
      });
      return { kind: "finished", reply: "Done." };
    });
    const leftDoc = new Y.Doc();
    leftDoc.transact(() => {
      const blocks = leftDoc.getXmlFragment(MIND_CONTENT_FIELD);
      const p1 = new Y.XmlElement("paragraph");
      p1.setAttribute(BLOCK_ID_ATTRIBUTE, "blk-secret");
      p1.setAttribute(INCLUDE_IN_CONTEXT_ATTRIBUTE, false as unknown as string);
      const t1 = new Y.XmlText(`${SELECTED} Confidential board number is 99.`);
      p1.insert(0, [t1]);
      const p2 = new Y.XmlElement("paragraph");
      p2.setAttribute(BLOCK_ID_ATTRIBUTE, "blk-public");
      const t2 = new Y.XmlText("Public footnote.");
      p2.insert(0, [t2]);
      blocks.insert(0, [p1, p2]);
    });
    await core3.applyMindUpdate(mind3.id, Y.encodeStateAsUpdate(leftDoc));
    leftDoc.destroy();
    await ask3({
      words: "Shorten this",
      quote: SELECTED,
      selection: [
        {
          blockId: "blk-secret",
          before: "",
          after: " Confidential board number is 99.",
        },
      ],
    });
    expect(statusOf(box.leftOut)).toBe("waiting");
    expect(whyOf(box.leftOut)).toBe(translate("en", "agents.propose.outsideSelection"));
    expect(whyOf(box.leftOut)).not.toContain("Confidential board number");
  });
});
