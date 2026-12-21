/**
 * Unit tests for item-level staged Proposal rollback (`src/shared/proposalRollback.ts`, #4392):
 * pins Yjs `_item` / `_start` provenance behavior across paragraphs, inline `PROPOSAL_INSERT_MARK`
 * runs, bullet lists, tables, and `keepRevised` revision block-id collisions.
 */
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  BLOCK_ID_ATTRIBUTE,
  GENERATED_MARK,
  MIND_CONTENT_FIELD,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
} from "../../src/core/api";
import { blockProposal, setProposal } from "../../src/core/proposals/write";
import { messageReference } from "../../src/core/references";
import { setOrigins } from "../../src/shared/blockOrigins";
import { markKeyOf } from "../../src/shared/markKeys";
import { diffStateVectors } from "../../src/shared/proposalRollback";
import {
  keepRevised,
  pendingProposals,
  resolveProposals,
  restoreRevised,
} from "../../src/shared/proposals";

function syncPair() {
  const core = new Y.Doc();
  const editor = new Y.Doc();
  const pushToEditor = () => Y.applyUpdate(editor, Y.encodeStateAsUpdate(core), "from-core");
  const pushToCore = () => Y.applyUpdate(core, Y.encodeStateAsUpdate(editor), "from-editor");
  return {
    core,
    editor,
    coreBlocks: core.getXmlFragment(MIND_CONTENT_FIELD),
    editorBlocks: editor.getXmlFragment(MIND_CONTENT_FIELD),
    pushToEditor,
    pushToCore,
  };
}

function paragraphWith(id: string, text: string): Y.XmlElement {
  const p = new Y.XmlElement("paragraph");
  p.setAttribute(BLOCK_ID_ATTRIBUTE, id);
  p.insert(0, [new Y.XmlText(text)]);
  return p;
}

describe("item-level staged Proposal rollback (#4392)", () => {
  // protects=rejecting a staged inline PROPOSAL_INSERT_MARK run deletes only the AI's words (GENERATED_MARK) and keeps the User's words inside it, which carry the Proposal's mark but not the AI's, with the mark cleared; fails_when=resolveProposalText deletes the entire marked run
  it("preserves User text typed inside a staged PROPOSAL_INSERT_MARK run and clears the mark", () => {
    const inserted = { [markKeyOf(PROPOSAL_INSERT_MARK, "ins-1")]: { id: "ins-1", request: "r1" } };
    const { core, editor, coreBlocks, editorBlocks, pushToEditor, pushToCore } = syncPair();
    core.transact(() => coreBlocks.insert(0, [paragraphWith("p1", "Hello world.")]));

    const before = Y.decodeStateVector(Y.encodeStateVector(core));
    core.transact(() => {
      const text = (coreBlocks.get(0) as Y.XmlElement).get(0) as Y.XmlText;
      text.format(6, 5, {
        [markKeyOf(PROPOSAL_DELETE_MARK, "ins-1")]: { id: "ins-1", request: "r1" },
      });
      text.insert(11, "harbour", { ...inserted, [GENERATED_MARK]: {} });
    });
    const staged = diffStateVectors(before, Y.decodeStateVector(Y.encodeStateVector(core)));
    pushToEditor();

    editor.transact(() => {
      const text = (editorBlocks.get(0) as Y.XmlElement).get(0) as Y.XmlText;
      text.insert(14, "USER ", inserted);
    }, "user");
    pushToCore();

    core.transact(() => {
      resolveProposals(coreBlocks, (ref) => ref.request === "r1", "reject", undefined, staged);
    });
    pushToEditor();

    const resultText = (editorBlocks.get(0) as Y.XmlElement).get(0) as Y.XmlText;
    expect(resultText.toString()).toBe("Hello worldUSER .");
    expect(pendingProposals(editorBlocks)).toEqual([]);
  });

  // protects=rejecting a staged bulletList keeps only the list item containing User typing and drops untouched AI items; fails_when=entire bulletList is deleted or AI items remain
  it("keeps only the list item containing User typing inside a staged bulletList", () => {
    const { core, editor, coreBlocks, editorBlocks, pushToEditor, pushToCore } = syncPair();
    const before = Y.decodeStateVector(Y.encodeStateVector(core));
    core.transact(() => {
      const list = new Y.XmlElement("bulletList");
      list.setAttribute(BLOCK_ID_ATTRIBUTE, "list-1");
      setProposal(list, blockProposal({ id: "prop-list", request: "r1" }, "insert", ""));
      const item1 = new Y.XmlElement("listItem");
      item1.insert(0, [paragraphWith("li-1", "First AI bullet")]);
      const item2 = new Y.XmlElement("listItem");
      item2.insert(0, [paragraphWith("li-2", "Second AI bullet")]);
      list.insert(0, [item1, item2]);
      coreBlocks.insert(0, [list]);
    });
    const staged = diffStateVectors(before, Y.decodeStateVector(Y.encodeStateVector(core)));
    pushToEditor();

    editor.transact(() => {
      const list = editorBlocks.get(0) as Y.XmlElement;
      const p1 = (list.get(0) as Y.XmlElement).get(0) as Y.XmlElement;
      (p1.get(0) as Y.XmlText).insert(6, "MY NOTE ");
    }, "user");
    pushToCore();

    core.transact(() => {
      resolveProposals(coreBlocks, (ref) => ref.request === "r1", "reject", undefined, staged);
    });
    pushToEditor();

    expect(pendingProposals(editorBlocks)).toEqual([]);
    const list = editorBlocks.get(0) as Y.XmlElement;
    expect(list.nodeName).toBe("bulletList");
    expect(list.length).toBe(1);
    const keptText = ((list.get(0) as Y.XmlElement).get(0) as Y.XmlElement).get(0) as Y.XmlText;
    expect(keptText.toString()).toBe("MY NOTE ");
  });

  // protects=rejecting a staged table where the User typed in one cell preserves that row with valid cell paragraphs and drops untouched AI rows; fails_when=table is deleted whole or leaves invalid empty cells
  it("keeps a row containing User typing inside a staged table with valid rectangular cells", () => {
    const { core, editor, coreBlocks, editorBlocks, pushToEditor, pushToCore } = syncPair();
    const makeRow = (c1: string, c2: string) => {
      const row = new Y.XmlElement("tableRow");
      const cell1 = new Y.XmlElement("tableCell");
      cell1.insert(0, [paragraphWith(`c1-${c1}`, c1)]);
      const cell2 = new Y.XmlElement("tableCell");
      cell2.insert(0, [paragraphWith(`c2-${c2}`, c2)]);
      row.insert(0, [cell1, cell2]);
      return row;
    };

    const before = Y.decodeStateVector(Y.encodeStateVector(core));
    core.transact(() => {
      const table = new Y.XmlElement("table");
      table.setAttribute(BLOCK_ID_ATTRIBUTE, "tbl-1");
      setProposal(table, blockProposal({ id: "prop-tbl", request: "r1" }, "insert", ""));
      table.insert(0, [makeRow("H1", "H2"), makeRow("A", "B")]);
      coreBlocks.insert(0, [table]);
    });
    const staged = diffStateVectors(before, Y.decodeStateVector(Y.encodeStateVector(core)));
    pushToEditor();

    editor.transact(() => {
      const table = editorBlocks.get(0) as Y.XmlElement;
      const row1 = table.get(1) as Y.XmlElement;
      const cell1 = row1.get(0) as Y.XmlElement;
      const p = cell1.get(0) as Y.XmlElement;
      (p.get(0) as Y.XmlText).insert(1, "42");
    }, "user");
    pushToCore();

    core.transact(() => {
      resolveProposals(coreBlocks, (ref) => ref.request === "r1", "reject", undefined, staged);
    });
    pushToEditor();

    expect(pendingProposals(editorBlocks)).toEqual([]);
    const table = editorBlocks.get(0) as Y.XmlElement;
    expect(table.nodeName).toBe("table");
    expect(table.length).toBe(1);
    const keptRow = table.get(0) as Y.XmlElement;
    expect(keptRow.length).toBe(2);
    const cell0 = keptRow.get(0) as Y.XmlElement;
    const cell1 = keptRow.get(1) as Y.XmlElement;
    expect(((cell0.get(0) as Y.XmlElement).get(0) as Y.XmlText).toString()).toBe("42");
    expect(cell1.length).toBe(1);
    expect((cell1.get(0) as Y.XmlElement).nodeName).toBe("paragraph");
  });

  // protects=when a staged revision replaced a block keeping its blockId and the User typed inside the new block, rollback gives the preserved User-typed block a fresh id so restoreRevised still restores the original block; fails_when=id collision stops restoreRevised from putting the original block back
  it("re-ids a preserved User-typed block on revision rollback so restoreRevised restores the original", () => {
    const { core, editor, coreBlocks, editorBlocks, pushToEditor, pushToCore } = syncPair();
    core.transact(() => coreBlocks.insert(0, [paragraphWith("orig-1", "Original text.")]));

    const before = Y.decodeStateVector(Y.encodeStateVector(core));
    core.transact(() => {
      const orig = coreBlocks.get(0) as Y.XmlElement;
      keepRevised(coreBlocks, "r-rev", [orig]);
      coreBlocks.delete(0, 1);
      const revised = paragraphWith("orig-1", "Revised AI text.");
      setProposal(revised, blockProposal({ id: "prop-rev", request: "r-rev" }, "insert", ""));
      coreBlocks.insert(0, [revised]);
    });
    const staged = diffStateVectors(before, Y.decodeStateVector(Y.encodeStateVector(core)));
    pushToEditor();

    editor.transact(() => {
      const p = editorBlocks.get(0) as Y.XmlElement;
      (p.get(0) as Y.XmlText).insert(8, "USER ");
    }, "user");
    pushToCore();

    core.transact(() => {
      resolveProposals(coreBlocks, (ref) => ref.request === "r-rev", "reject", undefined, staged);
    });
    pushToEditor();

    expect(pendingProposals(editorBlocks)).toEqual([]);
    const texts = editorBlocks
      .toArray()
      .map((el) => ((el as Y.XmlElement).get(0) as Y.XmlText).toString());
    expect(texts).toContain("Original text.");
    expect(texts).toContain("USER ");
    expect(
      editorBlocks.toArray().every((el) => !(el as Y.XmlElement).getAttribute(PROPOSAL_ATTRIBUTE)),
    ).toBe(true);
  });

  it("restoreRevised returns empty when absent or pending, anchors after a sibling block, and returns origin answers", () => {
    const { core, coreBlocks } = syncPair();
    core.transact(() => {
      coreBlocks.insert(0, [
        paragraphWith("anchor-1", "First paragraph."),
        paragraphWith("target-1", "Original middle."),
        paragraphWith("tail-1", "Last paragraph."),
      ]);
    });

    expect(core.transact(() => restoreRevised(coreBlocks, "no-such-request"))).toEqual([]);

    setOrigins(core, ["target-1"], {
      from: messageReference("conv-1", "ans-42"),
      question: "What was it?",
    });

    core.transact(() => {
      const target = coreBlocks.get(1) as Y.XmlElement;
      keepRevised(coreBlocks, "r-anchor", [target]);
      coreBlocks.delete(1, 1);
      const replacement = paragraphWith("rep-1", "Replacement text.");
      setProposal(
        replacement,
        blockProposal({ id: "prop-anchor", request: "r-anchor" }, "insert", ""),
      );
      coreBlocks.insert(1, [replacement]);
    });

    expect(core.transact(() => restoreRevised(coreBlocks, "r-anchor"))).toEqual([]);

    const restored = core.transact(() => {
      coreBlocks.delete(1, 1);
      return restoreRevised(coreBlocks, "r-anchor");
    });
    expect(restored).toHaveLength(1);
    expect(restored[0]?.from).toContain('"messageId":"ans-42"');
    const texts = coreBlocks
      .toArray()
      .map((el) => ((el as Y.XmlElement).get(0) as Y.XmlText).toString());
    expect(texts).toEqual(["First paragraph.", "Original middle.", "Last paragraph."]);
  });
});
