/**
 * Lowest-level regression test for keeping a sentence's `claimCheck` mark across collapsed
 * rewrites and Accept (paragraph, list item, table cell; completely new words and half-kept words).
 */
import { getSchema } from "@tiptap/core";
import { yXmlFragmentToProseMirrorRootNode } from "@tiptap/y-tiptap";
import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import { markedSentences, markSentence } from "../../src/core/answers/checks/sentences";
import {
  BLOCK_ID_ATTRIBUTE,
  type ClaimCheckAttributes,
  MIND_CONTENT_FIELD,
} from "../../src/core/api";
import { proposeRewrite, readSelection } from "../../src/core/proposals/write";
import { claimsOf } from "../../src/renderer/src/editor/claimChecks";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { resolveProposals } from "../../src/shared/proposals";

const schema = getSchema(noteExtensions());

const ORIGINAL = "The ferry runs twice a day in summer across the harbour to the island.";
const COMPLETELY_NEW = "Gulls circle buoy 2.";
const HALF_KEPT = "In summer, boats cross the harbour to the nearby rock twice.";

function supportedCheck(text: string, id = "chk-1"): ClaimCheckAttributes {
  return {
    id,
    request: "req-check",
    action: "check-against-documents",
    state: "supported",
    reason: null,
    detail: null,
    providerId: null,
    modelId: "scripted",
    agent: null,
    text,
    evidence: {
      passageId: "p-1",
      documentId: "doc-1",
      documentName: "Tides",
      contentHash: "hash-1",
      quote: text,
      location: null,
      pageFrom: 3,
      pageTo: 3,
      check: "found",
      checkReason: null,
    },
    says: null,
    unsupported: null,
    calculation: null,
    citedCaseUnchecked: false,
    citedCaseFound: false,
    scope: { folderId: null, widened: false },
    versions: [{ documentId: "doc-1", contentHash: "hash-1" }],
    excluded: [],
    checkedAt: "2027-01-01T00:00:00.000Z",
  };
}

function makeNoteWith(container: "paragraph" | "listItem" | "tableCell", text: string) {
  const doc = new Y.Doc();
  const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
  const p = new Y.XmlElement("paragraph");
  p.setAttribute(BLOCK_ID_ATTRIBUTE, "blk-target");
  const t = new Y.XmlText();
  p.insert(0, [t]);
  if (container === "paragraph") {
    blocks.insert(0, [p]);
  } else if (container === "listItem") {
    const ul = new Y.XmlElement("bulletList");
    ul.setAttribute(BLOCK_ID_ATTRIBUTE, "blk-list");
    const li = new Y.XmlElement("listItem");
    li.insert(0, [p]);
    ul.insert(0, [li]);
    blocks.insert(0, [ul]);
  } else {
    const table = new Y.XmlElement("table");
    table.setAttribute(BLOCK_ID_ATTRIBUTE, "blk-table");
    const row = new Y.XmlElement("tableRow");
    const cell = new Y.XmlElement("tableCell");
    cell.insert(0, [p]);
    row.insert(0, [cell]);
    table.insert(0, [row]);
    blocks.insert(0, [table]);
  }
  t.insert(0, text);
  markSentence(p, 0, text.length, supportedCheck(text));
  return { doc, blocks, p, t };
}

function shownClaims(blocks: Y.XmlFragment) {
  const pmDoc = yXmlFragmentToProseMirrorRootNode(blocks, schema);
  return claimsOf(pmDoc, {
    footing: "not-yet-known",
    versions: new Map([["doc-1", "hash-1"]]),
    folderId: null,
    scope: null,
  }).claims;
}

describe("rewriting a checked sentence keeps its check mark as needs-recheck after Accept", () => {
  test.each([
    { container: "paragraph" as const, label: "completely new words", rewrite: COMPLETELY_NEW },
    { container: "paragraph" as const, label: "half of the words kept", rewrite: HALF_KEPT },
    { container: "listItem" as const, label: "completely new words", rewrite: COMPLETELY_NEW },
    { container: "listItem" as const, label: "half of the words kept", rewrite: HALF_KEPT },
    { container: "tableCell" as const, label: "completely new words", rewrite: COMPLETELY_NEW },
    { container: "tableCell" as const, label: "half of the words kept", rewrite: HALF_KEPT },
  ])("$container rewritten with $label", ({ container, rewrite }) => {
    const { doc, blocks, t } = makeNoteWith(container, ORIGINAL);
    expect(shownClaims(blocks).map((c) => c.shown.state)).toEqual(["supported"]);

    const read = readSelection(
      blocks,
      { blockId: "blk-target", offset: 0 },
      { blockId: "blk-target", offset: t.length },
      null,
      true,
    );
    expect(read.ok).toBe(true);
    if (!read.ok) return;

    let id = 0;
    doc.transact(() => {
      proposeRewrite(read.selection, rewrite, "req-rewrite", () => `prop-${++id}`, new Map(), {
        oneForOne: true,
      });
    });

    // Clone before resolving so we test both Accept and Reject from the same waiting state.
    const snap = Y.encodeStateAsUpdate(doc);

    // Reject restores the original sentence and its supported check.
    const rejectDoc = new Y.Doc();
    Y.applyUpdate(rejectDoc, snap);
    const rejectBlocks = rejectDoc.getXmlFragment(MIND_CONTENT_FIELD);
    rejectDoc.transact(() => resolveProposals(rejectBlocks, () => true, "reject"));
    expect(shownClaims(rejectBlocks).map((c) => c.shown.state)).toEqual(["supported"]);
    rejectDoc.destroy();

    // Accept keeps the check mark across the full rewritten sentence and marks it needs-recheck.
    doc.transact(() => resolveProposals(blocks, () => true, "accept"));
    const afterMarks = markedSentences(blocks);
    expect(afterMarks).toHaveLength(1);
    expect(afterMarks[0]).toMatchObject({ from: 0, to: rewrite.length });
    expect(shownClaims(blocks).map((c) => c.shown.state)).toEqual(["needs-recheck"]);
    doc.destroy();
  });
});
