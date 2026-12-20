import type { Editor } from "@tiptap/core";
import { describe, expect, onTestFinished, test, vi } from "vitest";
import * as Y from "yjs";
import {
  type CheckClaimInput,
  type Citation,
  type ClaimCheckResult,
  type ComparisonProblem,
  type CoreEvents,
  type Document,
  MIND_CONTENT_FIELD,
  type Settings,
} from "../../src/core";
import { createElement, type NodeJSON, nodeOf } from "../../src/core/answers/blocks";
import type { ComparisonCellHandle } from "../../src/renderer/src/comparisonCellHandle";
import {
  cancelCellCardOpen,
  scheduleCellCardOpen,
  useComparisonCells,
} from "../../src/renderer/src/comparisonCellState";
import {
  comparisonCellCopySlice,
  comparisonCellLocation,
  comparisonCellsAllReviewed,
  comparisonCellsSelected,
  comparisonCellText,
  editComparisonCell,
  startComparisonCellEdit,
  toggleComparisonCellsReviewed,
} from "../../src/renderer/src/comparisonCells";
import {
  comparisonCellAt,
  comparisonCellRange,
  comparisonCellSelection,
} from "../../src/renderer/src/comparisonSelection";
import { expandComparisonTable } from "../../src/renderer/src/comparisons";
import { citationsIn, copiedText } from "../../src/renderer/src/editor/copyNotes";
import { useAppStore } from "../../src/renderer/src/store";
import { comparisonCellOf } from "../../src/shared/comparisons";
import {
  addSignOff,
  comparisonCellBasis,
  comparisonCellContent,
  comparisonCellSignOff,
  comparisonCellTarget,
  signOffsOf,
} from "../../src/shared/signOffs";
import { createTempDataFolder, startCore } from "../helpers/core";
import { boundEditor } from "../helpers/editor";
import { connectToMind } from "../helpers/mindClient";

interface CellTarget {
  kind: "cell";
  tableId: string;
  documentId: string;
  questionId: string;
}

function comparisonCellSignOffs(doc: Y.Doc, target: CellTarget) {
  const wanted = comparisonCellTarget(target.tableId, target.documentId, target.questionId);
  return signOffsOf(doc).filter((record) => record.target.id === wanted.id);
}

const ADA = { name: "Ada Lovelace", personId: "person-ada" };

/** How the cell's mark shows in the editor now, for `personId`: checked, changed since, or none. */
function markIn(editor: Editor, doc: Y.Doc, target: CellTarget, personId: string | null = null) {
  const location = comparisonCellLocation(cellHandle(editor, target.documentId, target.questionId));
  if (!location) throw new Error("The cell is gone.");
  return comparisonCellSignOff(
    signOffsOf(doc),
    comparisonCellTarget(target.tableId, target.documentId, target.questionId),
    comparisonCellContent(location.cell.toJSON()),
    new Map(useAppStore.getState().documents.map((each) => [each.id, each.contentHash])),
    personId,
  );
}

/** The User as Settings name them, and the cited Documents at their versions now. */
function signedInWith(documents: { id: string; contentHash: string }[]): void {
  useAppStore.setState({
    settings: { author: ADA.name, user: { personId: ADA.personId } } as unknown as Settings,
    documents: documents as unknown as Document[],
  });
  onTestFinished(() => useAppStore.setState({ settings: null, documents: [] }));
}

const reviewed = (editor: Editor, doc: Y.Doc, target: CellTarget): boolean =>
  markIn(editor, doc, target)?.state === "checked";

const checks = vi.hoisted(() => ({
  calls: [] as CheckClaimInput[],
  handler: null as ((input: CheckClaimInput) => Promise<ClaimCheckResult>) | null,
}));

/** The core the window listens to, when a test bound it to one. */
const bridge = vi.hoisted(() => ({
  subscriptions: [] as (() => void)[],
  core: null as null | {
    on<E extends keyof CoreEvents>(
      event: E,
      listener: (payload: CoreEvents[E]) => void,
    ): () => void;
  },
}));

vi.mock("../../src/renderer/src/core", () => ({
  core: {
    on: <E extends keyof CoreEvents>(event: E, listener: (payload: CoreEvents[E]) => void) => {
      if (!bridge.core) {
        bridge.subscriptions.push(() => bridge.core?.on(event, listener));
        return () => undefined;
      }
      return bridge.core.on(event, listener);
    },
    checkClaim: async (input: CheckClaimInput) => {
      checks.calls.push(input);
      if (!checks.handler) throw new Error("No claim-check result scripted.");
      return checks.handler(input);
    },
  },
  files: {},
}));

const paragraph = (text: string): NodeJSON => ({
  type: "paragraph",
  content: [{ type: "text", text }],
});

const answer = (
  questionId: string,
  text: string,
  { problem, documentId }: { problem?: ComparisonProblem; documentId?: string } = {},
): NodeJSON => ({
  type: "comparisonCell",
  attrs: problem ? { questionId, status: "failed", problem } : { questionId, status: "done" },
  content: problem
    ? [paragraph("")]
    : [
        {
          type: "paragraph",
          content: [
            { type: "text", text },
            {
              type: "citation",
              attrs: {
                passageId: `${questionId}-${documentId}`,
                documentId,
                documentName: documentId,
                contentHash: `${documentId}-hash`,
                pageFrom: 1,
                pageTo: 1,
                quote: `${text} quote`,
                check: "found",
              },
            },
          ],
        },
      ],
});

/** A table of two columns and two rows, its Answers cited, as the core fills one. */
const table = (firstProblem?: ComparisonProblem, documentIds = ["doc-a", "doc-b"]): NodeJSON => ({
  type: "comparisonTable",
  attrs: {
    id: "table-1",
    questions: [
      { id: "q1", text: "Termination notice", label: "Notice" },
      { id: "q2", text: "Liability cap" },
    ],
  },
  content: documentIds.map((documentId) => ({
    type: "comparisonRow",
    attrs: { documentId, documentName: documentId },
    content: [
      answer("q1", "90 days", { problem: firstProblem, documentId }),
      answer("q2", "12 months", { documentId }),
    ],
  })),
});

/** A Mind's editor holding that table, bound to Yjs so ⌘Z is the note's own. */
async function boundTable(firstProblem?: ComparisonProblem, documentIds?: string[]) {
  const dataDir = await createTempDataFolder();
  const core = startCore(dataDir);
  onTestFinished(() => core.close());
  const mind = await core.createMind({ title: "Suppliers" });
  const client = await connectToMind(core, mind.id);
  client.doc.transact(() => {
    client.doc
      .getXmlFragment(MIND_CONTENT_FIELD)
      .push([
        createElement(paragraph("Shortlist")),
        createElement(table(firstProblem, documentIds)),
      ]);
  });
  await client.settled();
  const editor = boundEditor(client);
  const before = editor.getJSON();
  bridge.core = core;
  for (const subscribe of bridge.subscriptions.splice(0)) subscribe();
  onTestFinished(() => {
    bridge.core = null;
  });
  return { core, client, editor, mind, before };
}

const cellHandle = (
  editor: Editor,
  documentId = "doc-a",
  questionId = "q1",
): ComparisonCellHandle => ({
  editor,
  mindId: "mind-1",
  tableId: "table-1",
  documentId,
  questionId,
  anchor: { focus: () => undefined } as unknown as HTMLElement,
});

function cellStateForTest(): void {
  resetCellState();
  onTestFinished(resetCellState);
}

function resetCellState(): void {
  checks.calls.length = 0;
  checks.handler = null;
  useComparisonCells.setState({
    current: null,
    selected: {},
    card: null,
    editing: null,
    checkProblems: {},
    checking: {},
  });
}

const citationFor = (documentId: string, quote: string): Citation => ({
  passageId: `passage-${documentId}`,
  documentId,
  documentName: documentId,
  contentHash: `${documentId}-hash`,
  pageFrom: 1,
  pageTo: 1,
  location: null,
  quote,
  check: "found",
  checkReason: null,
});

const claimResult = (evidence: Citation | null): ClaimCheckResult => ({
  verdict: evidence ? "supported" : "unsupported",
  evidence,
  says: null,
  unsupported: null,
  calculation: null,
  citedCaseUnchecked: false,
  citedCaseFound: false,
  versions: [],
  excluded: [],
});

describe("Comparison cells", () => {
  test("a Shift range is rectangular and arrows do not cross a row's edge", async () => {
    cellStateForTest();
    const { editor } = await boundTable();
    const handle = cellHandle(editor);
    expect(
      comparisonCellRange(
        handle,
        { documentId: "doc-a", questionId: "q1" },
        {
          documentId: "doc-b",
          questionId: "q2",
        },
      ),
    ).toEqual([
      { documentId: "doc-a", questionId: "q1" },
      { documentId: "doc-a", questionId: "q2" },
      { documentId: "doc-b", questionId: "q1" },
      { documentId: "doc-b", questionId: "q2" },
    ]);
    expect(comparisonCellAt(handle, "left")).toBeNull();
    expect(comparisonCellAt(handle, "up")).toBeNull();
    expect(comparisonCellAt(handle, "right")).toEqual({ documentId: "doc-a", questionId: "q2" });
    expect(comparisonCellAt(handle, "down")).toEqual({ documentId: "doc-b", questionId: "q1" });
    expect(comparisonCellAt(cellHandle(editor, "doc-a", "q2"), "right")).toBeNull();
  });

  test("a deselected current cell is absent from keyboard targets but remains the context target", async () => {
    cellStateForTest();
    const { editor } = await boundTable();
    const deselected = cellHandle(editor, "doc-a", "q2");
    useComparisonCells.setState({
      current: { tableId: "table-1", documentId: "doc-a", questionId: "q2" },
      selected: {
        "table-1": {
          anchor: { documentId: "doc-a", questionId: "q1" },
          cells: [{ documentId: "doc-a", questionId: "q1" }],
        },
      },
    });
    const selected = useComparisonCells.getState().selected["table-1"]?.cells;
    expect(comparisonCellSelection(deselected, selected, false)).toEqual([
      { documentId: "doc-a", questionId: "q1" },
    ]);
    expect(comparisonCellSelection(deselected, selected, true)).toEqual([
      { documentId: "doc-a", questionId: "q2" },
    ]);
  });

  test("Checked by me records the selected cells and restores them in one Undo step", async () => {
    cellStateForTest();
    const { editor, before, client } = await boundTable();
    const handle = cellHandle(editor);
    const selected = [
      { documentId: "doc-a", questionId: "q1" },
      { documentId: "doc-b", questionId: "q1" },
    ];
    const first = selected[0];
    if (!first) throw new Error("No cell selected.");
    useComparisonCells.setState({
      current: { tableId: "table-1", ...first },
      selected: { "table-1": { anchor: first, cells: selected } },
    });
    expect(comparisonCellsSelected(handle)).toEqual(selected);
    expect(toggleComparisonCellsReviewed(handle, selected, ADA)).toBe(true);
    for (const target of selected) {
      expect(reviewed(editor, client.doc, { kind: "cell", tableId: "table-1", ...target })).toBe(
        true,
      );
      expect(
        comparisonCellSignOffs(client.doc, { kind: "cell", tableId: "table-1", ...target }),
      ).toMatchObject([
        {
          id: expect.any(String),
          at: expect.any(String),
          contentHash: expect.any(String),
          deletedAt: null,
          name: ADA.name,
          personId: ADA.personId,
        },
      ]);
    }
    expect(
      reviewed(editor, client.doc, {
        kind: "cell",
        tableId: "table-1",
        documentId: "doc-a",
        questionId: "q2",
      }),
    ).toBe(false);
    editor.commands.undo();
    expect(editor.getJSON()).toEqual(before);
    for (const target of selected)
      expect(
        comparisonCellSignOffs(client.doc, { kind: "cell", tableId: "table-1", ...target }),
      ).toEqual([]);
    editor.commands.redo();
    for (const target of selected)
      expect(
        comparisonCellSignOffs(client.doc, { kind: "cell", tableId: "table-1", ...target })[0]
          ?.deletedAt,
      ).toBeNull();
  });

  // protects=a hand edit keeps every person's "Checked by me" on the cell, shown as checked before it changed, with who made it and the Document's version, and Undo shows it checked again (#1933); fails_when=the edit deletes a mark or a mark has no name, person or version; no_claim=the card's words, which the smoke spec covers.
  test("a hand edit keeps everyone's mark as checked before it changed, and Undo shows it checked again", async () => {
    cellStateForTest();
    signedInWith([{ id: "doc-a", contentHash: "doc-a-hash" }]);
    const { editor, client } = await boundTable();
    const handle = cellHandle(editor);
    const target = {
      kind: "cell",
      tableId: "table-1",
      documentId: "doc-a",
      questionId: "q1",
    } as const;
    expect(toggleComparisonCellsReviewed(handle, [target])).toBe(true);
    const location = comparisonCellLocation(handle);
    if (!location) throw new Error("The cell is gone.");
    addSignOff(client.doc, {
      id: "mark-bob",
      target: comparisonCellTarget("table-1", "doc-a", "q1"),
      at: "2026-10-27T09:00:00.000Z",
      contentHash: comparisonCellBasis(comparisonCellContent(location.cell.toJSON())),
      deletedAt: null,
      name: "Bob Marley",
      personId: "person-bob",
    });
    expect(comparisonCellSignOffs(client.doc, target)).toMatchObject([
      { name: "Bob Marley" },
      { name: ADA.name, personId: ADA.personId, versions: { "doc-a": "doc-a-hash" } },
    ]);
    expect(comparisonCellsAllReviewed(handle, [target])).toBe(true);

    checks.handler = async () => claimResult(null);
    await expect(editComparisonCell(handle, "Sixty days")).resolves.toBe(true);
    expect(comparisonCellSignOffs(client.doc, target)).toHaveLength(2);
    expect(markIn(editor, client.doc, target, ADA.personId)).toMatchObject({
      state: "changed",
      mine: true,
    });
    expect(markIn(editor, client.doc, target, "person-bob")).toMatchObject({
      state: "changed",
      name: "Bob Marley",
    });
    expect(comparisonCellsAllReviewed(handle, [target])).toBe(false);

    editor.commands.undo();
    expect(markIn(editor, client.doc, target, ADA.personId)?.state).toBe("checked");
    expect(comparisonCellsAllReviewed(handle, [target])).toBe(true);
  });

  // protects=a newer version of the cited Document shows the cell's mark as changed, so "Checked by me" shows unticked (#1933); fails_when=the mark still counts as checked against a Document that changed; no_claim=how the version is read from the Library.
  test("a newer version of the cited Document shows the cell's mark as changed", async () => {
    cellStateForTest();
    signedInWith([{ id: "doc-a", contentHash: "doc-a-hash" }]);
    const { editor } = await boundTable();
    const handle = cellHandle(editor);
    const marked = { documentId: "doc-a", questionId: "q1" };
    expect(toggleComparisonCellsReviewed(handle, [marked])).toBe(true);
    expect(comparisonCellsAllReviewed(handle, [marked])).toBe(true);

    useAppStore.setState({
      documents: [{ id: "doc-a", contentHash: "doc-a-v2" }] as unknown as Document[],
    });
    expect(comparisonCellsAllReviewed(handle, [marked])).toBe(false);
  });

  // protects=the core and the editor read a cell's mark from the same words and Citations, so a mark made in the editor is the one an export reads; fails_when=the two read different hashes for one cell; no_claim=none beyond protects.
  test("the core and the editor read a cell's mark the same way", async () => {
    const { editor, client } = await boundTable();
    const location = comparisonCellLocation(cellHandle(editor));
    const table = client.doc
      .getXmlFragment(MIND_CONTENT_FIELD)
      .toArray()
      .find(
        (element): element is Y.XmlElement =>
          element instanceof Y.XmlElement && element.getAttribute("id") === "table-1",
      );
    const row = table?.toArray()[0];
    const cell = row instanceof Y.XmlElement ? row.toArray()[0] : undefined;
    if (!location || !(cell instanceof Y.XmlElement)) throw new Error("The cell is gone.");
    const fromEditor = comparisonCellContent(location.cell.toJSON());
    expect(fromEditor.citations).toHaveLength(1);
    expect(comparisonCellBasis(comparisonCellContent(nodeOf(cell)))).toBe(
      comparisonCellBasis(fromEditor),
    );
  });

  test("a hand edit keeps a supported Citation, preserves a literal marker and is one Undo step", async () => {
    cellStateForTest();
    const { editor, before } = await boundTable();
    const handle = cellHandle(editor);
    checks.handler = async () => claimResult(citationFor("doc-a", "The agreement allows 30 days."));
    await expect(editComparisonCell(handle, "30 days[^1]")).resolves.toBe(true);
    expect(checks.calls).toHaveLength(1);
    expect(checks.calls[0]).toMatchObject({
      claim: "30 days[^1]",
      scope: { folderIds: [], tagIds: [], documentIds: ["doc-a"] },
      cited: [{ quote: "90 days quote", documentId: "doc-a" }],
    });
    const location = comparisonCellLocation(handle);
    if (!location) throw new Error("The edited cell is gone.");
    expect(comparisonCellOf(location.cell.attrs)).toMatchObject({ edited: true, reviewed: false });
    expect(citationsIn(location.cell.content)).toHaveLength(1);
    expect(citationsIn(location.cell.content)[0]).toMatchObject({
      quote: "The agreement allows 30 days.",
      check: "found",
    });
    expect(comparisonCellText(location.cell)).toBe("30 days[^1]");
    editor.commands.undo();
    expect(editor.getJSON()).toEqual(before);
  });

  test("an unsupported edit keeps no Citation, and a failed check leaves the original for Retry", async () => {
    cellStateForTest();
    const { editor, before } = await boundTable();
    const handle = cellHandle(editor);
    checks.handler = async () => claimResult(null);
    await expect(editComparisonCell(handle, "30 days[^1]")).resolves.toBe(true);
    let location = comparisonCellLocation(handle);
    if (!location) throw new Error("The edited cell is gone.");
    expect(citationsIn(location.cell.content)).toHaveLength(0);
    expect(comparisonCellText(location.cell)).toBe("30 days[^1]");
    editor.commands.undo();
    expect(editor.getJSON()).toEqual(before);

    let attempts = 0;
    checks.handler = async () => {
      attempts++;
      if (attempts === 1) throw new Error("Provider unavailable");
      return claimResult(citationFor("doc-a", "Thirty days."));
    };
    await expect(editComparisonCell(handle, "30 days")).resolves.toBe(false);
    expect(editor.getJSON()).toEqual(before);
    const problem = useComparisonCells.getState().checkProblems["table-1:doc-a:q1"];
    expect(problem?.message).toBe("Couldn’t check the edited cell’s Citations. Try again.");
    await problem?.retry();
    location = comparisonCellLocation(handle);
    if (!location) throw new Error("The retried cell is gone.");
    expect(attempts).toBe(2);
    expect(comparisonCellText(location.cell)).toBe("30 days");
    expect(citationsIn(location.cell.content)).toHaveLength(1);
    expect(useComparisonCells.getState().checkProblems["table-1:doc-a:q1"]).toBeUndefined();
  });

  test("Undo and a newer edit invalidate a late Citation result", async () => {
    cellStateForTest();
    const { editor, before } = await boundTable();
    const handle = cellHandle(editor);
    let finish: (result: ClaimCheckResult) => void = () => {
      throw new Error("The claim check was not started.");
    };
    checks.handler = () =>
      new Promise<ClaimCheckResult>((resolve) => {
        finish = resolve;
      });
    const pending = editComparisonCell(handle, "30 days");
    expect(useComparisonCells.getState().checking["table-1:doc-a:q1"]).toBe(true);
    expect(toggleComparisonCellsReviewed(handle, comparisonCellsSelected(handle), ADA)).toBe(true);
    editor.commands.undo();
    finish(claimResult(citationFor("doc-a", "Thirty days.")));
    await expect(pending).resolves.toBe(false);
    expect(editor.getJSON()).toEqual(before);
    expect(useComparisonCells.getState().checking["table-1:doc-a:q1"]).toBeUndefined();

    const later = editComparisonCell(handle, "45 days");
    startComparisonCellEdit(handle);
    finish(claimResult(citationFor("doc-a", "Forty-five days.")));
    await expect(later).resolves.toBe(false);
    expect(editor.getJSON()).toEqual(before);
  });

  test("copy uses the selected cells and the Notes clipboard's Sources", async () => {
    cellStateForTest();
    useAppStore.setState({
      library: {
        groups: [],
        deletedGroups: [],
        assignments: [],
        documentWalls: {},
      } as unknown as ReturnType<typeof useAppStore.getState>["library"],
    });
    onTestFinished(() => useAppStore.setState({ library: null }));
    const { editor } = await boundTable();
    const handle = cellHandle(editor);
    const selected = [
      { documentId: "doc-a", questionId: "q1" },
      { documentId: "doc-a", questionId: "q2" },
    ];
    const first = selected[0];
    if (!first) throw new Error("No cell selected.");
    useComparisonCells.setState({
      current: { tableId: "table-1", ...first },
      selected: { "table-1": { anchor: first, cells: selected } },
    });
    const slice = comparisonCellCopySlice(handle);
    if (!slice) throw new Error("Nothing was copied.");
    const copied = copiedText(slice.content, editor.state.schema, {
      language: "en",
      documents: [],
    });
    expect(copied).toContain("Document\tNotice\tLiability cap\tSources");
    expect(copied).toContain("doc-a\t90 days[1]\t12 months[1]\tNotice: doc-a, p. 1");
    expect(copied).toContain("Sources");
    expect(copied).toContain("90 days quote");
    expect(copied).toContain("12 months quote");
  });

  test("Escape or collapsing an expanded table cancels a pending cell card open (#1741)", () => {
    vi.useFakeTimers();
    const target = new EventTarget();
    vi.stubGlobal("window", {
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      addEventListener: target.addEventListener.bind(target),
      removeEventListener: target.removeEventListener.bind(target),
      dispatchEvent: target.dispatchEvent.bind(target),
    });
    onTestFinished(() => {
      cancelCellCardOpen();
      vi.unstubAllGlobals();
      vi.useRealTimers();
    });
    const opened = vi.fn();
    scheduleCellCardOpen("table-1:doc-a:q1", opened, 160);
    target.dispatchEvent(Object.assign(new Event("keydown"), { key: "Escape" }));
    vi.advanceTimersByTime(300);
    expect(opened).not.toHaveBeenCalled();

    scheduleCellCardOpen("table-1:doc-a:q1", opened, 160);
    expandComparisonTable(null);
    vi.advanceTimersByTime(300);
    expect(opened).not.toHaveBeenCalled();

    scheduleCellCardOpen("table-1:doc-a:q1", opened, 160);
    useComparisonCells.getState().clearSelection("table-1");
    vi.advanceTimersByTime(300);
    expect(opened).not.toHaveBeenCalled();

    scheduleCellCardOpen("table-1:doc-a:q1", opened, 160);
    vi.advanceTimersByTime(160);
    expect(opened).toHaveBeenCalledTimes(1);
  });
});
