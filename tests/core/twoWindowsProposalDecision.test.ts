/**
 * Two windows open on the same Note deciding the same waiting Proposal at almost the same moment:
 * each window runs `decideProposals` on its own local Y.Doc and sends its Yjs update through
 * `core.applyMindUpdate` asynchronously, so the core merges both updates as a CRDT.
 */
import { randomUUID } from "node:crypto";
import type { JSONContent } from "@tiptap/core";
import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import {
  CITATION_NODE,
  GENERATED_MARK,
  MIND_PROPOSAL_REQUESTS_FIELD,
  MIND_REVISIONS_FIELD,
  MIND_TEXT_ORIGINS_FIELD,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_INSERT_MARK,
} from "../../src/core";
import { originMaps } from "../../src/shared/blockOrigins";
import { markKeyOf } from "../../src/shared/markKeys";
import {
  decideProposals,
  decisionsOn,
  outOfDateProposals,
  pendingProposals,
  recordedTarget,
  recordProposalRequest,
} from "../../src/shared/proposals";
import { textOriginOf } from "../../src/shared/textOrigins";
import { setUpWithDocuments } from "../helpers/citations";
import { createTempDataFolder, startCore } from "../helpers/core";
import { editingModel, wholeParagraph } from "../helpers/editing";
import { connectToMind, type MindClient } from "../helpers/mindClient";
import { readMind, shownWithChanges, writeMind } from "../helpers/minds";

const EDITOR_ORIGIN = Symbol("editor");

function paragraph(text: string, id = randomUUID()): JSONContent & { attrs: { id: string } } {
  return {
    type: "paragraph",
    attrs: { id },
    content: text ? [{ type: "text", text }] : [],
  };
}

/**
 * Decides the waiting Proposal concurrently in two windows (accepting in `accepter`, rejecting in
 * `rejecter`) before either window receives the other's `"mind.update"`, then delivers both updates
 * through `core.applyMindUpdate` in the requested order.
 */
async function raceAcceptAndReject(
  accepter: MindClient,
  rejecter: MindClient,
  order: "accept-first" | "reject-first" = "accept-first",
): Promise<{ accepterUndo: Y.UndoManager; rejecterUndo: Y.UndoManager }> {
  const undoOf = (client: MindClient) =>
    new Y.UndoManager(
      [
        client.blocks,
        client.doc.getMap(MIND_PROPOSAL_REQUESTS_FIELD),
        client.doc.getMap(MIND_REVISIONS_FIELD),
        client.doc.getMap(MIND_TEXT_ORIGINS_FIELD),
        ...originMaps(client.doc),
      ],
      { trackedOrigins: new Set([EDITOR_ORIGIN]), captureTimeout: 0 },
    );
  const accepterUndo = undoOf(accepter);
  const rejecterUndo = undoOf(rejecter);

  accepter.goOffline();
  rejecter.goOffline();

  accepter.doc.transact(() => {
    decideProposals(accepter.blocks, () => true, "accept");
  }, EDITOR_ORIGIN);
  rejecter.doc.transact(() => {
    decideProposals(rejecter.blocks, () => true, "reject");
  }, EDITOR_ORIGIN);

  if (order === "accept-first") {
    await accepter.goOnline();
    await rejecter.goOnline();
  } else {
    await rejecter.goOnline();
    await accepter.goOnline();
  }
  await accepter.settled();
  await rejecter.settled();
  return { accepterUndo, rejecterUndo };
}

describe("two windows deciding the same waiting Proposal concurrently", () => {
  // protects=concurrent Accept and Reject on an inline replacement keeps either the old words or the new words rather than deleting both; fails_when=Yjs tombstones from both windows erase both the removed words and the inserted replacement.
  test.each(["accept-first", "reject-first"] as const)(
    "inline word replacement keeps one wording instead of losing both (%s)",
    async (order) => {
      const {
        core,
        mind,
        client: first,
      } = await setUpWithDocuments(
        editingModel(() => "The budget is 12 million."),
        [],
      );
      const second = await connectToMind(core, mind.id);
      const note = paragraph("The budget is 10 million.");
      writeMind(first, [note]);
      await first.settled();
      await expect.poll(() => shownWithChanges(second)).toEqual(["The budget is 10 million."]);

      const result = await core.editWithAi(
        wholeParagraph(first, mind.id, note.attrs.id, "instruction", "Update 10 to 12"),
      );
      expect(result).toMatchObject({ kind: "proposed", proposals: 1 });
      await expect
        .poll(() => shownWithChanges(first))
        .toEqual(["The budget is [-10-]{+12+} million."]);
      await expect
        .poll(() => shownWithChanges(second))
        .toEqual(["The budget is [-10-]{+12+} million."]);

      const { accepterUndo, rejecterUndo } = await raceAcceptAndReject(first, second, order);
      const expected = ["The budget is 10 million.", "The budget is 12 million."];
      expect(expected).toContain(shownWithChanges(first)[0]);
      expect(shownWithChanges(second)).toEqual(shownWithChanges(first));
      expect(pendingProposals(first.blocks)).toEqual([]);

      accepterUndo.destroy();
      rejecterUndo.destroy();
      core.close();
    },
  );

  // protects=concurrent Accept and Reject on a whole-block replacement keeps either the old Block or the new Block; fails_when=both Blocks are deleted and the Note loses the Block entirely.
  test("whole-block replacement keeps either the old paragraph or the new heading", async () => {
    const core = startCore(await createTempDataFolder());
    const mind = await core.createMind({ title: "Whole block" });
    const first = await connectToMind(core, mind.id);
    const second = await connectToMind(core, mind.id);

    const request = "req-whole-block";
    const id = "prop-whole-block";
    const target = recordedTarget("First draft about revenue growth.");
    first.doc.transact(() => {
      const oldBlock = new Y.XmlElement("paragraph");
      oldBlock.setAttribute("id", randomUUID());
      oldBlock.insert(0, [new Y.XmlText("First draft about revenue growth.")]);
      (oldBlock as unknown as Y.XmlElement<Record<string, object>>).setAttribute(
        PROPOSAL_ATTRIBUTE,
        { id, request, kind: "delete", target },
      );
      const newBlock = new Y.XmlElement("heading");
      newBlock.setAttribute("id", randomUUID());
      (newBlock as unknown as Y.XmlElement<Record<string, number | object>>).setAttribute(
        "level",
        2,
      );
      newBlock.insert(0, [new Y.XmlText("Summary")]);
      (newBlock as unknown as Y.XmlElement<Record<string, object>>).setAttribute(
        PROPOSAL_ATTRIBUTE,
        { id, request, kind: "insert", target },
      );
      first.blocks.insert(0, [oldBlock, newBlock]);
    });
    await first.settled();
    await expect
      .poll(() => shownWithChanges(second))
      .toEqual(["- First draft about revenue growth.", "+ Summary"]);

    const { accepterUndo, rejecterUndo } = await raceAcceptAndReject(first, second);
    const lines = shownWithChanges(first);
    expect(lines).toHaveLength(1);
    expect(["First draft about revenue growth.", "Summary"]).toContain(lines[0]);
    expect(shownWithChanges(second)).toEqual(lines);

    accepterUndo.destroy();
    rejecterUndo.destroy();
    core.close();
  });

  // protects=Undo in either window after concurrent Accept and Reject never restores a half-marked Proposal; fails_when=one window's Undo resurrects only its own deleted half still carrying a proposalDelete or out-of-date proposalInsert mark.
  test("Undo in either window after concurrent Accept and Reject does not leave half-marked text", async () => {
    const {
      core,
      mind,
      client: first,
    } = await setUpWithDocuments(
      editingModel(() => "The budget is 12 million."),
      [],
    );
    const second = await connectToMind(core, mind.id);
    const note = paragraph("The budget is 10 million.");
    writeMind(first, [note]);
    await first.settled();
    await core.editWithAi(
      wholeParagraph(first, mind.id, note.attrs.id, "instruction", "Update 10 to 12"),
    );
    await expect
      .poll(() => shownWithChanges(second))
      .toEqual(["The budget is [-10-]{+12+} million."]);

    const { accepterUndo, rejecterUndo } = await raceAcceptAndReject(first, second);

    // Undoing in the rejecting window resurrects only `{+12+}` while `10` stays gone, leaving a
    // half-marked Proposal that is also immediately out of date and cannot be accepted.
    rejecterUndo.undo();
    await second.settled();
    await expect.poll(() => shownWithChanges(first)).toEqual(shownWithChanges(second));
    const afterUndo = shownWithChanges(first);
    const stale = outOfDateProposals(first.blocks);
    expect({ afterUndo, stale: stale.size }).toEqual({
      afterUndo: ["The budget is [-10-]{+12+} million."],
      stale: 0,
    });

    accepterUndo.destroy();
    rejecterUndo.destroy();
    core.close();
  });

  // protects=concurrent Accept and Reject on a change that moves an inline Citation keeps untouched words after it; fails_when=joinTexts on Reject appends trailing text into the middle XmlText that Accept deletes.
  test("moving a Citation across untouched text does not lose the untouched trailing words", async () => {
    const core = startCore(await createTempDataFolder());
    const mind = await core.createMind({ title: "Moved cite" });
    const first = await connectToMind(core, mind.id);
    const second = await connectToMind(core, mind.id);

    const request = "req-move-cite";
    const id = "prop-move-cite";
    const target = recordedTarget("\uFFFC");
    first.doc.transact(() => {
      const p = new Y.XmlElement("paragraph");
      p.setAttribute("id", randomUUID());
      const oldCite = new Y.XmlElement(CITATION_NODE);
      oldCite.setAttribute("id", "cite-old");
      oldCite.setAttribute("documentId", "doc-1");
      oldCite.setAttribute("documentName", "Report");
      oldCite.setAttribute("quote", "Q");
      oldCite.setAttribute("check", "found");
      (oldCite as unknown as Y.XmlElement<Record<string, object>>).setAttribute(
        PROPOSAL_ATTRIBUTE,
        { id, request, kind: "delete", target },
      );
      const newCite = new Y.XmlElement(CITATION_NODE);
      newCite.setAttribute("id", "cite-new");
      newCite.setAttribute("documentId", "doc-1");
      newCite.setAttribute("documentName", "Report");
      newCite.setAttribute("quote", "Q");
      newCite.setAttribute("check", "found");
      (newCite as unknown as Y.XmlElement<Record<string, object>>).setAttribute(
        PROPOSAL_ATTRIBUTE,
        { id, request, kind: "insert", target },
      );
      p.insert(0, [
        new Y.XmlText("Alpha "),
        oldCite,
        new Y.XmlText(" Beta "),
        newCite,
        new Y.XmlText(" Gamma untouched."),
      ]);
      first.blocks.insert(0, [p]);
    });
    await first.settled();
    await expect.poll(() => pendingProposals(second.blocks).map((p) => p.id)).toEqual([id]);

    const { accepterUndo, rejecterUndo } = await raceAcceptAndReject(first, second);
    const text = readMind(first).textContent;
    expect(text).toContain("Gamma untouched.");
    expect(readMind(second).textContent).toBe(text);

    accepterUndo.destroy();
    rejecterUndo.destroy();
    core.close();
  });

  // protects=concurrent Accept and Reject on a listItem's replaced leading paragraph keeps a schema-valid Note and its nested items; fails_when=both leading paragraphs are deleted and liftNested never runs, leaving a listItem starting with a nested list.
  test("replacing a list item's leading paragraph keeps a valid Note and its nested item", async () => {
    const core = startCore(await createTempDataFolder());
    const mind = await core.createMind({ title: "Nested list" });
    const first = await connectToMind(core, mind.id);
    const second = await connectToMind(core, mind.id);

    const request = "req-list-lead";
    const id = "prop-list-lead";
    const target = recordedTarget("Old parent");
    first.doc.transact(() => {
      const outer = new Y.XmlElement("bulletList");
      outer.setAttribute("id", randomUUID());
      const item = new Y.XmlElement("listItem");
      const oldLead = new Y.XmlElement("paragraph");
      oldLead.setAttribute("id", randomUUID());
      oldLead.insert(0, [new Y.XmlText("Old parent")]);
      (oldLead as unknown as Y.XmlElement<Record<string, object>>).setAttribute(
        PROPOSAL_ATTRIBUTE,
        { id, request, kind: "delete", target },
      );
      const newLead = new Y.XmlElement("paragraph");
      newLead.setAttribute("id", randomUUID());
      newLead.insert(0, [new Y.XmlText("New parent")]);
      (newLead as unknown as Y.XmlElement<Record<string, object>>).setAttribute(
        PROPOSAL_ATTRIBUTE,
        { id, request, kind: "insert", target },
      );
      const nested = new Y.XmlElement("bulletList");
      nested.setAttribute("id", randomUUID());
      const childItem = new Y.XmlElement("listItem");
      const childPara = new Y.XmlElement("paragraph");
      childPara.setAttribute("id", randomUUID());
      childPara.insert(0, [new Y.XmlText("Untouched child")]);
      childItem.insert(0, [childPara]);
      nested.insert(0, [childItem]);
      item.insert(0, [oldLead, newLead, nested]);
      outer.insert(0, [item]);
      first.blocks.insert(0, [outer]);
    });
    await first.settled();
    await expect.poll(() => pendingProposals(second.blocks).map((p) => p.id)).toEqual([id]);

    const { accepterUndo, rejecterUndo } = await raceAcceptAndReject(first, second);
    const parsed = readMind(first);
    expect(parsed.textContent).toContain("Untouched child");

    accepterUndo.destroy();
    rejecterUndo.destroy();
    core.close();
  });

  // protects=concurrent Accept and Reject on an outside-agent insert never leaves third-party origin or accepted count when the inserted words were deleted; fails_when=Accept's textOrigins and proposalRequests metadata survive alongside Reject's deletion.
  test("outside-agent insert does not stamp third-party origin when Reject deletes the words", async () => {
    const core = startCore(await createTempDataFolder());
    const mind = await core.createMind({ title: "Outside agent" });
    const first = await connectToMind(core, mind.id);
    const second = await connectToMind(core, mind.id);

    const blockId = randomUUID();
    const request = "req-agent-insert";
    const id = "prop-agent-insert";
    first.doc.transact(() => {
      recordProposalRequest(first.doc, request, {
        source: "outside-agent",
        agent: "Claude Code",
        pairingId: "pair-1",
        createdAt: "2026-12-26T00:00:00Z",
      });
      const p = new Y.XmlElement("paragraph");
      p.setAttribute("id", blockId);
      const t = new Y.XmlText();
      p.insert(0, [t]);
      first.blocks.insert(0, [p]);
      t.insert(0, "My own sentence. ");
      t.insert(t.length, "Agent addition.", {
        [markKeyOf(PROPOSAL_INSERT_MARK, id)]: { id, request, target: recordedTarget("") },
        [GENERATED_MARK]: true,
      });
    });
    await first.settled();
    await expect
      .poll(() => shownWithChanges(second))
      .toEqual(["My own sentence. {+Agent addition.+}"]);

    const { accepterUndo, rejecterUndo } = await raceAcceptAndReject(first, second);
    // Reject deleted the inserted words; the Block must not be stamped as outside-agent text
    // nor recorded as accepted.
    expect(shownWithChanges(first)).toEqual(["My own sentence. "]);
    expect(textOriginOf(first.doc, blockId)).toBeNull();
    expect(decisionsOn(first.doc, request)).toEqual({ accepted: 0, rejected: 1 });

    accepterUndo.destroy();
    rejecterUndo.destroy();
    core.close();
  });
});
