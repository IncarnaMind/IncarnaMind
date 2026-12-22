import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import { createElement as createYElement } from "../../src/core/answers/blocks";
import { markSentence } from "../../src/core/answers/checks/sentences";
import {
  BLOCK_ID_ATTRIBUTE,
  type CheckDoc,
  type ClaimCheckAttributes,
  MIND_CONTENT_FIELD,
  MIND_SETTINGS_FIELD,
} from "../../src/core/api";
import { type FormulaLeftOut, writeVerification } from "../../src/shared/verification";
import { mountViewerDom } from "../helpers/viewerDom";

vi.hoisted(() => {
  if (!("window" in globalThis)) {
    const stubDoc = { oninput: null, createElement: () => ({ oninput: null, style: {} }) };
    Object.assign(globalThis, { window: { document: stubDoc }, document: stubDoc });
  }
});

function buildWorkbookCheckDoc(
  targetId: string,
  value: string,
  markCell: boolean,
  valBlockId = "c-val",
  leftOut: readonly FormulaLeftOut[] = [],
): CheckDoc {
  const doc = new Y.Doc();
  try {
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    const table = createYElement({
      type: "table",
      attrs: { [BLOCK_ID_ATTRIBUTE]: "tbl-1" },
      content: [
        {
          type: "tableRow",
          content: [
            {
              type: "tableHeader",
              content: [
                {
                  type: "paragraph",
                  attrs: { [BLOCK_ID_ATTRIBUTE]: "h1" },
                  content: [{ type: "text", text: "Metric" }],
                },
              ],
            },
            {
              type: "tableHeader",
              content: [
                {
                  type: "paragraph",
                  attrs: { [BLOCK_ID_ATTRIBUTE]: "h2" },
                  content: [{ type: "text", text: "Amount" }],
                },
              ],
            },
          ],
        },
        {
          type: "tableRow",
          content: [
            {
              type: "tableCell",
              content: [
                {
                  type: "paragraph",
                  attrs: { [BLOCK_ID_ATTRIBUTE]: "c-lbl" },
                  content: [{ type: "text", text: "Vessels" }],
                },
              ],
            },
            {
              type: "tableCell",
              content: [
                {
                  type: "paragraph",
                  attrs: { [BLOCK_ID_ATTRIBUTE]: valBlockId },
                  content: [{ type: "text", text: value }],
                },
              ],
            },
          ],
        },
      ],
    });
    blocks.insert(0, [table]);
    if (markCell) {
      const dataRow = table.get(1) as Y.XmlElement;
      const cell = dataRow.get(1) as Y.XmlElement;
      const p2 = cell.get(0) as Y.XmlElement;
      const check: ClaimCheckAttributes = {
        id: "chk-1",
        request: "req-1",
        action: "find-support",
        state: "supported",
        reason: null,
        detail: null,
        providerId: null,
        modelId: null,
        agent: "Claude Code",
        text: value,
        evidence: null,
        says: null,
        unsupported: null,
        calculation: null,
        citedCaseUnchecked: false,
        citedCaseFound: false,
        scope: { folderId: null, widened: false },
        versions: [],
        excluded: [],
        checkedAt: "2026-01-01T00:00:00.000Z",
        outside: true,
      };
      markSentence(p2, 0, value.length, check);
    }
    writeVerification(doc.getMap(MIND_SETTINGS_FIELD), {
      documentId: "doc-wb",
      documentName: "Fleet.xlsx",
      pages: { [valBlockId]: 1 },
      claims: null,
      comments: false,
      workbook: {
        sheet: "Sheet1",
        range: "A1:B2",
        checked: 0,
        unchecked: 0,
        formulaBlocks: [],
        typedBlocks: [valBlockId],
        cells: { [valBlockId]: "Sheet1!B2" },
        differs: [],
        ...(leftOut.length > 0 && { leftOut }),
      },
    });
    return {
      targetId,
      of: { kind: "file", documentId: "doc-wb", contentHash: "hash-1" },
      state: Y.encodeStateAsUpdate(doc),
    };
  } finally {
    doc.destroy();
  }
}

describe("evaluateFileCheck structure cache (#4232)", () => {
  let dom: ReturnType<typeof mountViewerDom>;

  beforeEach(() => {
    dom = mountViewerDom(() => ({ status: 404, bytes: new Uint8Array() }));
  });

  afterEach(async () => {
    await dom.unmount();
  });

  test("reuses immutable references and cellNames when marks land on the same targetId, and invalidates on text or targetId change", async () => {
    const { evaluateFileCheck } = await import("../../src/renderer/src/fileCheck");
    const context = { documents: [], keptCitationTexts: [], folderId: null };

    const unmarked = evaluateFileCheck(
      buildWorkbookCheckDoc("file:fc-cache-1", "500", false),
      context,
    );
    const marked = evaluateFileCheck(
      buildWorkbookCheckDoc("file:fc-cache-1", "500", true),
      context,
    );

    expect(marked.marks).toHaveLength(1);
    expect(marked.marks[0]?.state).toBe("supported");
    // Its cell has a result of its own, so the list gives the cell and not its row.
    expect(marked.marks[0]?.row).toBeUndefined();
    expect(marked.cellNames).toBe(unmarked.cellNames);
    expect(marked.references).toBe(unmarked.references);
    expect(marked.cellNames["c-val"]).toBe("Vessels · Amount");

    // A different targetId with identical text must not alias fc-cache-1's cached blockIds.
    const other = evaluateFileCheck(
      buildWorkbookCheckDoc("file:fc-cache-2", "500", true, "c-val-2"),
      context,
    );
    expect(other.cellNames).not.toBe(marked.cellNames);
    expect(other.cellNames["c-val-2"]).toBe("Vessels · Amount");
    expect(other.cellNames["c-val"]).toBeUndefined();

    // Text change on the same targetId invalidates the structure cache.
    const edited = evaluateFileCheck(
      buildWorkbookCheckDoc("file:fc-cache-1", "999", true),
      context,
    );
    expect(edited.cellNames).not.toBe(marked.cellNames);
    expect(edited.marks[0]?.text).toBe("999");
  });

  test("a sum that leaves a figure out needs a look, though every typed-in figure is supported (#4972)", async () => {
    const { evaluateFileCheck } = await import("../../src/renderer/src/fileCheck");
    const context = { documents: [], keptCitationTexts: [], folderId: null };
    const leavesOut = {
      blockId: "c-total",
      cell: "Sheet1!B9",
      quote: "All\t500",
      figures: [{ heading: "Ferries", shown: "20" }],
      more: 0,
    };
    const { evaluation } = evaluateFileCheck(
      buildWorkbookCheckDoc("file:fc-left-out", "500", true, "c-val", [leavesOut]),
      context,
    );
    expect(evaluation.health.lookClaims).toHaveLength(0);
    expect(evaluation.state).toMatchObject({ kind: "needs-look", look: 1 });
  });
});
