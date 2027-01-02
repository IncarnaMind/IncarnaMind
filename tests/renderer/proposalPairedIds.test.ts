/**
 * Waiting block replacement ID preservation tests (Fault 12): when a waiting replacement keeps
 * the same Citation or Footnote ID in both the `delete` and `insert` halves, closing and
 * reopening the Note, rejecting, accepting, or making an unrelated edit keeps the original ID
 * so "Checked by me" sign-offs survive Accept and Refuse. Pasting a copy still mints a new ID.
 */
import type { JSONContent } from "@tiptap/core";
import { beforeAll, expect, test } from "vitest";
import {
  CITATION_NODE,
  FOOTNOTE_NODE,
  MIND_SIGN_OFFS_FIELD,
  PROPOSAL_ATTRIBUTE,
} from "../../src/core/api";
import { ProposalReview, resolveInEditor } from "../../src/renderer/src/editor/proposalReview";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { boundEditor } from "../helpers/editor";
import { connectToMind } from "../helpers/mindClient";
import { writeMind } from "../helpers/minds";
import { replyingModel } from "../helpers/models";

interface ToolAnswer {
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
}

function idsOf(doc: JSONContent, type: string): string[] {
  const ids: string[] = [];
  const walk = (node: JSONContent) => {
    if (node.type === type && typeof node.attrs?.id === "string") {
      ids.push(node.attrs.id);
    }
    for (const child of node.content ?? []) walk(child);
  };
  walk(doc);
  return ids;
}

beforeAll(async () => {
  await buildAgentShim();
}, 60_000);

test("waiting block replacement keeps Citation and Footnote IDs across reopen, unrelated edit, Accept, and Reject", async () => {
  const { core } = await startAgentsCore(replyingModel());
  const folder = await core.createLibraryGroup({ name: "Paired", description: "Paired IDs" });
  await core.setAgentsEnabled(true);
  const { launch } = await core.connectAgent({ name: "A", folderIds: [folder.id], propose: true });
  const agent = await connectLegacyAgent(launch);
  const mind = await core.createMind({ title: "Paired Note", folderId: folder.id });
  let client = await connectToMind(core, mind.id);

  try {
    writeMind(client, [
      {
        type: "heading",
        attrs: { id: "h-title", level: 1 },
        content: [{ type: "text", text: "Paired Note" }],
      },
      {
        type: "paragraph",
        attrs: { id: "p-body" },
        content: [
          { type: "text", text: "Budget is $48.2 for the quarter." },
          {
            type: CITATION_NODE,
            attrs: {
              id: "cit-keep-1",
              documentId: "doc-1",
              documentName: "Budget.pdf",
              quote: "Budget is $48.2.",
              check: "supported",
            },
          },
          {
            type: FOOTNOTE_NODE,
            attrs: { id: "fn-keep-1" },
            content: [{ type: "text", text: "Footnote detail." }],
          },
        ],
      },
    ]);
    // Record a "Checked by me" sign-off keyed by Citation ID
    client.doc.transact(() => {
      client.doc.getMap(MIND_SIGN_OFFS_FIELD).set("cit-keep-1", {
        at: "2026-03-14T10:00:00.000Z",
        quote: "Budget is $48.2.",
      });
    }, "sign-off");
    await client.settled();

    let editor = boundEditor(client, [ProposalReview]);

    // Trigger a waiting block replacement (paragraph -> blockquote) covering >50% of User text
    const read1 = (await agent.callTool({
      name: "read_mind",
      arguments: { mindId: mind.id, named: true },
    })) as unknown as ToolAnswer;
    const prop = (await agent.callTool({
      name: "propose_changes",
      arguments: {
        mindId: mind.id,
        version: String(read1.structuredContent?.version ?? ""),
        changes: [
          {
            paragraph: "¶1",
            text: "> Budget is $48.2 for the quarter.[kept:1][note:1]",
          },
        ],
      },
    })) as unknown as ToolAnswer;
    await client.settled();
    expect(prop.isError).not.toBe(true);
    expect(prop.structuredContent?.status).toBe("waiting");

    // Both halves hold the same Citation and Footnote IDs while waiting
    expect(idsOf(editor.getJSON(), CITATION_NODE)).toEqual(["cit-keep-1", "cit-keep-1"]);
    expect(idsOf(editor.getJSON(), FOOTNOTE_NODE)).toEqual(["fn-keep-1", "fn-keep-1"]);

    // 1. Close and reopen the Note -> neither Citation nor Footnote gets a new UUID
    editor.destroy();
    client.doc.destroy();
    await core.closeMind(mind.id);

    client = await connectToMind(core, mind.id);
    editor = boundEditor(client, [ProposalReview]);
    await client.settled();

    expect(idsOf(editor.getJSON(), CITATION_NODE)).toEqual(["cit-keep-1", "cit-keep-1"]);
    expect(idsOf(editor.getJSON(), FOOTNOTE_NODE)).toEqual(["fn-keep-1", "fn-keep-1"]);

    // 2. Unrelated edit (insert summary under title) -> IDs still stay intact
    const read2 = (await agent.callTool({
      name: "read_mind",
      arguments: { mindId: mind.id, named: true },
    })) as unknown as ToolAnswer;
    await agent.callTool({
      name: "propose_changes",
      arguments: {
        mindId: mind.id,
        version: String(read2.structuredContent?.version ?? ""),
        changes: [{ paragraph: "¶0+", text: "Short summary." }],
      },
    });
    await client.settled();
    expect(idsOf(editor.getJSON(), CITATION_NODE)).toEqual(["cit-keep-1", "cit-keep-1"]);
    expect(idsOf(editor.getJSON(), FOOTNOTE_NODE)).toEqual(["fn-keep-1", "fn-keep-1"]);

    // 3. Reject waiting change -> original Citation & Footnote keep their IDs and sign-off survives
    resolveInEditor(editor, "all", "reject");
    await client.settled();
    expect(idsOf(editor.getJSON(), CITATION_NODE)).toEqual(["cit-keep-1"]);
    expect(idsOf(editor.getJSON(), FOOTNOTE_NODE)).toEqual(["fn-keep-1"]);
    expect(client.doc.getMap(MIND_SIGN_OFFS_FIELD).has("cit-keep-1")).toBe(true);

    // 4. Undo reject, then Accept waiting change -> accepted Citation & Footnote keep IDs and sign-off survives
    editor.commands.undo();
    await client.settled();
    expect(idsOf(editor.getJSON(), CITATION_NODE)).toEqual(["cit-keep-1", "cit-keep-1"]);
    expect(idsOf(editor.getJSON(), FOOTNOTE_NODE)).toEqual(["fn-keep-1", "fn-keep-1"]);

    resolveInEditor(editor, "all", "accept");
    await client.settled();
    expect(idsOf(editor.getJSON(), CITATION_NODE)).toEqual(["cit-keep-1"]);
    expect(idsOf(editor.getJSON(), FOOTNOTE_NODE)).toEqual(["fn-keep-1"]);
    expect(client.doc.getMap(MIND_SIGN_OFFS_FIELD).has("cit-keep-1")).toBe(true);

    // 5. Negative case: pasting/copying a live Citation or Footnote still mints a fresh ID
    const liveDoc = editor.state.doc;
    let citPos = -1;
    let fnPos = -1;
    liveDoc.descendants((node, pos) => {
      if (node.type.name === CITATION_NODE && citPos < 0) citPos = pos;
      if (node.type.name === FOOTNOTE_NODE && fnPos < 0) fnPos = pos;
    });
    const citNode = liveDoc.nodeAt(citPos);
    const fnNode = liveDoc.nodeAt(fnPos);
    expect(citNode).not.toBeNull();
    expect(fnNode).not.toBeNull();
    if (citNode && fnNode) {
      // Simulate inserting a duplicate live Citation and a pasted Footnote (stripped id via UniqueID paste)
      const pastedFn = fnNode.type.create({ ...fnNode.attrs, id: null }, fnNode.content);
      editor.view.dispatch(
        editor.state.tr
          .insert(editor.state.doc.content.size - 1, citNode)
          .insert(editor.state.doc.content.size - 1, pastedFn),
      );
      await client.settled();
      const allCits = idsOf(editor.getJSON(), CITATION_NODE);
      const allFns = idsOf(editor.getJSON(), FOOTNOTE_NODE);
      expect(allCits).toHaveLength(2);
      expect(new Set(allCits).size).toBe(2);
      expect(allFns).toHaveLength(2);
      expect(new Set(allFns).size).toBe(2);
    }
    void PROPOSAL_ATTRIBUTE;
  } finally {
    await agent.close();
    core.close();
  }
}, 45_000);
