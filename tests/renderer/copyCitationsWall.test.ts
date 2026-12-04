import {
  type AnyExtension,
  Editor,
  Extension,
  getSchema,
  type JSONContent,
  Node,
} from "@tiptap/core";
import { NodeSelection, Plugin } from "@tiptap/pm/state";
import { CellSelection } from "@tiptap/pm/tables";
import { updateYFragment } from "@tiptap/y-tiptap";
import { DOMParser } from "linkedom";
import { describe, expect, onTestFinished, test, vi } from "vitest";
import * as Y from "yjs";
import {
  ANALYSIS_TABLE_ATTRIBUTE,
  ANALYSIS_TABLE_NODE,
  ANSWER_BLOCK,
  CALCULATED_FIGURE_NODE,
  type CalculatedFigure,
  CHART_NODE,
  CITATION_NODE,
  type Citation,
  COMPARISON_CELL_NODE,
  COMPARISON_ROW_NODE,
  COMPARISON_TABLE_NODE,
  DOCUMENT_CHIP_NODE,
  FOOTNOTE_NODE,
  MIND_FIGURE_RUNS_FIELD,
  QUESTION_BLOCK,
  type RetainedFigureAnalysis,
} from "../../src/core/api";
import { renderHtml } from "../../src/core/exports/html";
import { exportLabels } from "../../src/core/exports/labels";
import { renderMarkdown } from "../../src/core/exports/markdown";
import { readBlocks } from "../../src/core/mindText";
import {
  copyCalculatedFormula,
  copyEditorNode,
  writeClipboardText,
} from "../../src/renderer/src/clipboard";
import {
  COPY_INCOMPLETE_ATTRIBUTE,
  CopyCitations,
  FIGURE_RUNS_ATTRIBUTE,
  INTERNAL_COPY_MARK_ATTRIBUTE,
  sourceContext,
} from "../../src/renderer/src/editor/copyCitations";
import { copiedText } from "../../src/renderer/src/editor/copyNotes";
import { FigureEvidence } from "../../src/renderer/src/editor/figureEvidence";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { FORMULA_VERSION } from "../../src/shared/formula";

const storeState = vi.hoisted(() => ({
  library: null as
    | {
        groups: { id: string; name: string; parentId: string | null; keepInside: boolean }[];
        documentWalls?: Record<string, { wallId: string; byUser: boolean }>;
      }
    | null
    | undefined,
  documents: [] as { id: string; contentHash: string; name?: string }[],
  minds: [] as { id: string; folderId: string | null }[],
  keptCitationTexts: [],
  settings: { language: "en" as "en" | "zh-CN" },
  reportError: vi.fn(),
}));

vi.mock("../../src/renderer/src/store", () => ({
  useAppStore: { getState: () => storeState },
}));

function domDocument() {
  const doc = new DOMParser().parseFromString(
    "<html><head></head><body></body></html>",
    "text/html",
  );
  Object.defineProperty(doc, "styleSheets", { value: [] });
  Object.defineProperty(doc, "implementation", {
    value: { createHTMLDocument: domDocument },
  });
  return doc;
}

function mountEditor({
  content,
  runs = [],
  folderId = null,
  mindId = null,
  extraExtensions = [],
}: {
  content: JSONContent;
  runs?: RetainedFigureAnalysis[];
  folderId?: string | null;
  mindId?: string | null;
  extraExtensions?: AnyExtension[];
}) {
  const doc = domDocument();
  vi.stubGlobal("document", doc);
  vi.stubGlobal("window", doc.defaultView);
  vi.stubGlobal("requestAnimationFrame", () => 0);
  vi.stubGlobal("cancelAnimationFrame", () => {});
  vi.stubGlobal(
    "MutationObserver",
    class {
      observe() {}
      disconnect() {}
      takeRecords() {
        return [];
      }
    },
  );
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("getComputedStyle", () => ({
    fontStyle: "",
    fontWeight: "",
    fontSize: "",
    fontFamily: "",
    letterSpacing: "",
    textTransform: "",
    getPropertyValue: () => "",
  }));

  const element = doc.createElement("div", {});
  const editor = new Editor({
    element: element as unknown as HTMLElement,
    enableCoreExtensions: { clipboardTextSerializer: false },
    editorProps: { handleScrollToSelection: () => true },
    extensions: [
      ...noteExtensions(),
      ...extraExtensions,
      CopyCitations.configure({
        figureRuns: () => runs,
        folderId: () => folderId,
        mindId: () => mindId,
      }),
    ],
    content,
  });
  onTestFinished(() => {
    editor.destroy();
    vi.unstubAllGlobals();
  });
  return editor;
}

const secretDoc = { id: "doc-secret", contentHash: "h-secret", name: "Secret Ledger" };
const openDoc = { id: "doc-open", contentHash: "h-open", name: "Open Report" };

const secretCitation = {
  passageId: "p-secret",
  documentId: secretDoc.id,
  documentName: secretDoc.name,
  contentHash: secretDoc.contentHash,
  pageFrom: 1,
  pageTo: 1,
  location: { kind: "page" as const, from: 1, to: 1 },
  quote: "Secret revenue was $914,200.",
  check: "found" as const,
  checkReason: null,
};

const openCitation = {
  passageId: "p-open",
  documentId: openDoc.id,
  documentName: openDoc.name,
  contentHash: openDoc.contentHash,
  pageFrom: 2,
  pageTo: 2,
  location: { kind: "page" as const, from: 2, to: 2 },
  quote: "Open revenue was $100,000.",
  check: "found" as const,
  checkReason: null,
};

function currencyNumber(quote: string, chars: string, value: number) {
  return {
    chars,
    at: quote.indexOf(chars),
    value,
    scale: 1,
    scaleWord: null,
    unit: { kind: "currency" as const, code: "USD" },
    decimals: 0,
    approximate: false,
    reading: null,
  };
}

function formulaFigure(
  citation: Citation,
  inputChars: string,
  inputValue: number,
  shown: string,
): CalculatedFigure {
  return {
    label: "Revenue total",
    formula: "rev * 2",
    inputs: [
      {
        name: "rev",
        label: "Revenue 2025",
        citation,
        number: currencyNumber(citation.quote, inputChars, inputValue),
        cell: null,
        unitStatement: null,
      },
    ],
    value: inputValue * 2,
    unit: { kind: "currency", code: "USD" },
    approximate: false,
    shown,
    show: { language: "en", as: "number", decimals: 0, scale: null },
    literals: [{ text: "2", value: 2, at: 6 }],
    engine: FORMULA_VERSION,
    written: null,
  };
}

function workbookFigure(
  citation: typeof secretCitation,
  inputChars: string,
  inputValue: number,
  shown: string,
): CalculatedFigure {
  return {
    label: "Workbook net debt",
    formula: "",
    inputs: [
      {
        name: "b2",
        label: "Debt",
        citation,
        number: currencyNumber(citation.quote, inputChars, inputValue),
        cell: { sheet: "SecretSheet", ref: "B2", stored: inputValue },
        unitStatement: null,
      },
    ],
    value: inputValue,
    unit: { kind: "currency", code: "USD" },
    approximate: false,
    shown,
    show: { language: "en", as: "number", decimals: 0, scale: null },
    literals: [],
    engine: FORMULA_VERSION,
    written: null,
    workbook: {
      cell: {
        sheet: "SecretSheet",
        ref: "B4",
        label: "Total Debt",
        formula: "SUM(B2:B3)",
        value: inputValue,
        input: {
          name: "b4",
          label: "Total Debt",
          citation,
          number: currencyNumber(citation.quote, inputChars, inputValue),
          cell: { sheet: "SecretSheet", ref: "B4", stored: inputValue },
          unitStatement: null,
        },
      },
      steps: [],
      formulaCells: 1,
      moreInputs: 0,
      saved: inputValue,
      savedShown: shown,
      text: null,
      changes: [],
      kept: [],
      engine: 1,
    },
  };
}

function workbookTextFigure(citation: Citation, cellText: string): CalculatedFigure {
  return {
    label: "Workbook clause text",
    formula: "",
    inputs: [],
    value: cellText,
    unit: { kind: "plain" },
    approximate: false,
    shown: cellText,
    show: { language: "en", as: null, decimals: null, scale: null },
    literals: [],
    engine: FORMULA_VERSION,
    written: null,
    workbook: {
      cell: {
        sheet: "SecretSheet",
        ref: "C4",
        label: "Counterparty Clause",
        formula: "IF(B4>0, C2, C3)",
        value: cellText,
        input: null,
      },
      steps: [],
      formulaCells: 1,
      moreInputs: 0,
      saved: cellText,
      savedShown: cellText,
      text: { value: cellText, citation },
      changes: [],
      kept: [],
      engine: 1,
    },
  };
}

function exportEditorDoc(doc: Editor["state"]["doc"]): { markdown: string; html: string } {
  const ydoc = new Y.Doc();
  try {
    const fragment = ydoc.getXmlFragment("content");
    ydoc.transact(() =>
      updateYFragment(ydoc, fragment, doc, { mapping: new Map(), isOMark: new Map() }),
    );
    const blocks = readBlocks(fragment, {
      includeQuestions: true,
      trimBeforeCitation: true,
      footnote: (attrs) => ({
        source: typeof attrs.documentName === "string" ? attrs.documentName : "",
        unverified: false,
      }),
    });
    const labels = exportLabels("en");
    return {
      markdown: renderMarkdown("", blocks, labels).text,
      html: renderHtml(blocks, labels, {
        language: "en",
        name: "Pasted Note",
        font: null,
        lineSpacing: null,
      }),
    };
  } finally {
    ydoc.destroy();
  }
}

function analysisFixture(citation: Citation, runId: string, shown: string) {
  const figure: CalculatedFigure = {
    label: "Analysis sum",
    formula: "",
    inputs: [],
    value: 914200,
    unit: { kind: "currency", code: "USD" },
    approximate: false,
    shown,
    show: { language: "en", as: "number", decimals: 0, scale: null },
    literals: [],
    engine: FORMULA_VERSION,
    written: null,
    analysis: { analysis: 1, result: "total" },
  };
  const run: RetainedFigureAnalysis = {
    id: runId,
    title: "Secret Sheet Analysis",
    language: "python",
    code: 'result("total", 914200)',
    inputs: [
      {
        kind: "range",
        name: "ledger",
        citation,
        range: "A1:C10",
        rows: 9,
        columns: 3,
        rowCount: 9,
        cut: false,
        sha256: "b".repeat(64),
      },
    ],
    versions: null,
    codeSha256: "a".repeat(64),
    ranAt: "2026-10-12T14:30:00.000Z",
    values: [{ kind: "figure", name: "total", label: "Analysis sum", unit: null, value: 914200 }],
    tables: [
      {
        key: { result: "summary" },
        label: "Summary",
        table: {
          columns: ["Item", "Amount"],
          rows: [["Debt", 914200]],
          rowCount: 1,
          columnCount: 2,
        },
        columns: [],
      },
    ],
  };
  return { figure, run };
}

describe("CopyCitations wall-gating on copy and drag (#4059)", () => {
  // protects=when Library state is null or undefined, CopyCitations fails closed and strips walled verdict words, quotes, source names, and locations from clipboard HTML and plain text (#4059); fails_when=missing library state lets a walled Citation's verdict, quote, document name, or location into clipboard output.
  test("fails closed on clipboard copy when Library state is null or undefined (F1, F4)", () => {
    storeState.documents = [secretDoc];
    storeState.settings = { language: "en" };

    const content: JSONContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Claim " },
            {
              type: CITATION_NODE,
              attrs: {
                ...secretCitation,
                check: "contradicted",
                verdict: "Secret Ledger says $914,200.",
                verdictDocuments: [secretDoc.id],
              },
            },
            {
              type: FOOTNOTE_NODE,
              content: [
                { type: "text", text: "See " },
                { type: CITATION_NODE, attrs: secretCitation },
              ],
            },
          ],
        },
      ],
    };

    const editor = mountEditor({ content });
    for (const missing of [null, undefined]) {
      storeState.library = missing;
      const { dom, text } = editor.view.serializeForClipboard(
        editor.state.doc.slice(0, editor.state.doc.content.size),
      );
      const html = dom.innerHTML;
      expect(html).not.toContain("$914,200");
      expect(html).not.toContain("Secret Ledger");
      expect(html).not.toContain("p. 1");
      expect(html).not.toContain(secretDoc.id);
      expect(html).not.toContain("data-verdict");
      expect(html).not.toContain("data-quote");
      expect(html).not.toContain("data-document-name");
      expect(html).not.toContain("data-document-id");
      expect(html).not.toContain("data-location");
      expect(html).toContain("Kept inside its Folder");
      expect(text).not.toContain("$914,200");
      expect(text).not.toContain("Secret Ledger");
      expect(text).not.toContain("p. 1");
      expect(text).toContain("Kept inside its Folder");
    }
  });

  // protects=copying or dragging formula, workbook, and Analysis calculated Figures plus bound Analysis tables that draw on a walled Document flattens them to plain visible text with no embedded data-figure, data-incarnamind-figure-runs, or data-analysis-table metadata, while open Figures keep their metadata (#4059); fails_when=copy or drag leaves walled source metadata in data-figure, data-incarnamind-figure-runs, or data-analysis-table.
  test("flattens walled formula, workbook, and Analysis figures and drops blocked runs/table bindings on copy and drag (F3)", () => {
    storeState.documents = [secretDoc, openDoc];
    storeState.settings = { language: "en" };
    const secretAnalysis = analysisFixture(secretCitation, "run-secret", "$914,200");
    const openAnalysis = analysisFixture(openCitation, "run-open", "$100,000");

    const content: JSONContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Formula " },
            {
              type: CALCULATED_FIGURE_NODE,
              attrs: {
                id: "fig-formula-secret",
                figure: formulaFigure(secretCitation, "$914,200", 914200, "$1,828,400"),
                analysisId: null,
              },
            },
            { type: "text", text: " Workbook " },
            {
              type: CALCULATED_FIGURE_NODE,
              attrs: {
                id: "fig-workbook-secret",
                figure: workbookFigure(secretCitation, "$914,200", 914200, "$914,200"),
                analysisId: null,
              },
            },
            { type: "text", text: " Analysis " },
            {
              type: CALCULATED_FIGURE_NODE,
              attrs: {
                id: "fig-analysis-secret",
                figure: secretAnalysis.figure,
                analysisId: secretAnalysis.run.id,
              },
            },
            { type: "text", text: " Open " },
            {
              type: CALCULATED_FIGURE_NODE,
              attrs: {
                id: "fig-formula-open",
                figure: formulaFigure(openCitation, "$100,000", 100000, "$200,000"),
                analysisId: null,
              },
            },
            {
              type: CALCULATED_FIGURE_NODE,
              attrs: {
                id: "fig-analysis-open",
                figure: openAnalysis.figure,
                analysisId: openAnalysis.run.id,
              },
            },
          ],
        },
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Secret Table" },
            {
              type: ANALYSIS_TABLE_NODE,
              attrs: {
                id: "marker-secret",
                [ANALYSIS_TABLE_ATTRIBUTE]: {
                  id: secretAnalysis.run.id,
                  table: { result: "summary" },
                },
              },
            },
          ],
        },
        {
          type: "table",
          attrs: {
            [ANALYSIS_TABLE_ATTRIBUTE]: {
              id: secretAnalysis.run.id,
              table: { result: "summary" },
            },
          },
          content: [
            {
              type: "tableRow",
              content: [
                {
                  type: "tableCell",
                  content: [{ type: "paragraph", content: [{ type: "text", text: "Row 1" }] }],
                },
              ],
            },
          ],
        },
      ],
    };

    const editor = mountEditor({
      content,
      runs: [secretAnalysis.run, openAnalysis.run],
      folderId: null,
    });

    // Under a wall: every walled figure is flattened to plain text; open figures keep their data-figure & run.
    storeState.library = {
      groups: [{ id: "wall-1", name: "Vault", parentId: null, keepInside: true }],
      documentWalls: { [secretDoc.id]: { wallId: "wall-1", byUser: true } },
    };

    const fullSlice = editor.state.doc.slice(0, editor.state.doc.content.size);
    const copied = editor.view.serializeForClipboard(fullSlice);
    const html = copied.dom.innerHTML;

    // Visible figure values stay in the text; under a wall, default-deny flattens every
    // calculatedFigure (open or walled) to shown text and withholds blocked Analysis table cells.
    expect(html).toContain("$1,828,400");
    expect(html).toContain("$914,200");
    expect(html).toContain("$200,000");
    expect(html).toContain("$100,000");
    expect(html).toContain("Kept inside Vault");
    // Zero walled source identity, sheet, quote, run id, figure metadata, or blocked table cell text survives.
    expect(html).not.toContain("Secret Ledger");
    expect(html).not.toContain(secretDoc.id);
    expect(html).not.toContain("SecretSheet");
    expect(html).not.toContain("Secret revenue was");
    expect(html).not.toContain("Row 1");
    expect(html).not.toContain("run-secret");
    expect(html).not.toContain("fig-formula-secret");
    expect(html).not.toContain("fig-workbook-secret");
    expect(html).not.toContain("fig-analysis-secret");
    expect(html).not.toContain("fig-formula-open");
    expect(html).not.toContain("fig-analysis-open");
    expect(html).not.toContain("data-figure");
    expect(html).not.toContain(FIGURE_RUNS_ATTRIBUTE);
    expect(html).not.toContain("run-open");
    expect(html).not.toContain("data-analysis-table");
    expect(html).not.toContain(COPY_INCOMPLETE_ATTRIBUTE);

    // Drag uses the same ProseMirror clipboard serialization path (`dragstart` -> `serializeForClipboard`).
    editor.commands.selectAll();
    const origPosAtCoords = editor.view.posAtCoords.bind(editor.view);
    editor.view.posAtCoords = () => ({ pos: 1, inside: 0 });
    const dragged: Record<string, string> = {};
    const ViewEvent = editor.view.dom.ownerDocument.defaultView?.Event ?? Event;
    const dragEvent = new ViewEvent("dragstart", { bubbles: true, cancelable: true }) as DragEvent;
    Object.defineProperty(dragEvent, "clientX", { value: 1 });
    Object.defineProperty(dragEvent, "clientY", { value: 1 });
    Object.defineProperty(dragEvent, "dataTransfer", {
      value: {
        files: [],
        items: [],
        types: [],
        clearData: () => {},
        setData: (type: string, value: string) => {
          dragged[type] = value;
        },
        setDragImage: () => {},
      },
    });
    try {
      editor.view.dom.dispatchEvent(dragEvent);
    } finally {
      editor.view.posAtCoords = origPosAtCoords;
    }
    expect(dragged["text/html"]).toBeTruthy();
    const draggedHtml = dragged["text/html"] ?? "";
    expect(draggedHtml).toContain("$1,828,400");
    expect(draggedHtml).toContain("$914,200");
    expect(draggedHtml).toContain("$200,000");
    expect(draggedHtml).toContain("$100,000");
    expect(draggedHtml).not.toContain("Secret Ledger");
    expect(draggedHtml).not.toContain(secretDoc.id);
    expect(draggedHtml).not.toContain("SecretSheet");
    expect(draggedHtml).not.toContain("Row 1");
    expect(draggedHtml).not.toContain("run-secret");
    expect(draggedHtml).not.toContain("run-open");
    expect(draggedHtml).not.toContain("data-figure");
    expect(draggedHtml).not.toContain(FIGURE_RUNS_ATTRIBUTE);
    expect(draggedHtml).not.toContain("data-analysis-table");
    // Same-editor move preserves the original unsanitized slice in `view.dragging` so rearranging
    // text inside one Note does not flatten the User's own figures (#4059).
    expect(editor.view.dragging?.move).toBe(true);
    let draggingHasSecretFigure = false;
    editor.view.dragging?.slice.content.descendants((node) => {
      if (node.type.name === CALCULATED_FIGURE_NODE && node.attrs.id === "fig-formula-secret") {
        draggingHasSecretFigure = true;
      }
      return true;
    });
    expect(draggingHasSecretFigure).toBe(true);

    // Partial selection inside one cell of a blocked Analysis table withholds the cell content
    // whole (both via active `TextSelection` and via open-table `doc.slice`) so neither cell text
    // nor `analysisTable` binding leaves the Note.
    let rowCellPos: number | null = null;
    let tablePos: number | null = null;
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === "table" && tablePos === null) tablePos = pos;
      if (node.isText && node.text === "Row 1" && rowCellPos === null) {
        rowCellPos = pos;
        return false;
      }
      return true;
    });
    expect(rowCellPos).not.toBeNull();
    expect(tablePos).not.toBeNull();
    if (rowCellPos !== null && tablePos !== null) {
      editor.commands.setTextSelection({ from: rowCellPos, to: rowCellPos + 5 });
      const selCopy = editor.view.serializeForClipboard(editor.state.selection.content());
      expect(selCopy.dom.innerHTML).not.toContain("Row 1");
      expect(selCopy.text).not.toContain("Row 1");
      expect(selCopy.dom.innerHTML).toContain("Kept inside Vault");
      expect(selCopy.dom.innerHTML).not.toContain("run-secret");
      expect(selCopy.dom.innerHTML).not.toContain("analysisTable");
      expect(selCopy.dom.innerHTML).not.toContain("summary");
      expect(selCopy.dom.innerHTML).not.toContain("data-analysis-table");

      const tableSliceCopy = editor.view.serializeForClipboard(
        editor.state.doc.slice(tablePos, rowCellPos + 5),
      );
      expect(tableSliceCopy.dom.innerHTML).not.toContain("Row 1");
      expect(tableSliceCopy.text).not.toContain("Row 1");
      expect(tableSliceCopy.dom.innerHTML).toContain("Kept inside Vault");
    }

    // Missing Library state fails closed for ALL calculated figures (even open ones).
    storeState.library = null;
    const missingLibCopy = editor.view.serializeForClipboard(fullSlice);
    expect(missingLibCopy.dom.innerHTML).not.toContain("data-figure");
    expect(missingLibCopy.dom.innerHTML).not.toContain(FIGURE_RUNS_ATTRIBUTE);
    expect(missingLibCopy.dom.innerHTML).not.toContain("data-analysis-table");
    expect(missingLibCopy.dom.innerHTML).not.toContain("Row 1");
    expect(missingLibCopy.dom.innerHTML).not.toContain("Open Report");

    // Open Library positive control: all calculated figures, runs, and table cells stay intact.
    storeState.library = { groups: [], documentWalls: {} };
    const openCopy = editor.view.serializeForClipboard(fullSlice);
    expect(openCopy.dom.innerHTML).toContain("fig-formula-secret");
    expect(openCopy.dom.innerHTML).toContain("fig-workbook-secret");
    expect(openCopy.dom.innerHTML).toContain("fig-analysis-secret");
    expect(openCopy.dom.innerHTML).toContain("fig-formula-open");
    expect(openCopy.dom.innerHTML).toContain("fig-analysis-open");
    expect(openCopy.dom.innerHTML).toContain("run-secret");
    expect(openCopy.dom.innerHTML).toContain("run-open");
    expect(openCopy.dom.innerHTML).toContain("Row 1");
  });

  // protects=clipboard HTML and plain text withhold walled Citation document name and location, showing "Kept inside <Folder>" instead (#4059); fails_when=clipboard footnotes or plain-text Sources reveal a walled Document's name or page number.
  test("withholds walled Citation source name and location in clipboard HTML and plain text (F4)", () => {
    storeState.documents = [secretDoc, openDoc];
    storeState.settings = { language: "en" };
    storeState.library = {
      groups: [{ id: "wall-1", name: "Private Folder", parentId: null, keepInside: true }],
      documentWalls: { [secretDoc.id]: { wallId: "wall-1", byUser: true } },
    };

    const content: JSONContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Walled " },
            {
              type: CITATION_NODE,
              attrs: {
                ...secretCitation,
                check: "contradicted",
                verdict: "Secret Ledger says $914,200.",
                verdictDocuments: [secretDoc.id],
              },
            },
            { type: "text", text: " Open " },
            { type: CITATION_NODE, attrs: openCitation },
          ],
        },
      ],
    };

    const editor = mountEditor({ content });
    const { dom, text } = editor.view.serializeForClipboard(
      editor.state.doc.slice(0, editor.state.doc.content.size),
    );
    const html = dom.innerHTML;
    expect(html).not.toContain("Secret Ledger");
    expect(html).not.toContain("p. 1");
    expect(html).not.toContain(secretDoc.id);
    expect(html).toContain("Kept inside Private Folder");
    expect(html).toContain("Open Report, p. 2");
    expect(text).not.toContain("Secret Ledger");
    expect(text).not.toContain("p. 1");
    expect(text).toContain("Kept inside Private Folder");
    expect(text).toContain("Open Report, p. 2");
  });

  // protects=clipboard and drag use an allowlist sanitizer so Charts embedding walled Citations or figures AND any unknown/future custom node type carrying embedded source data are flattened to visible readable text with zero structured metadata leaked (#4059, D2); fails_when=copy or drag leaves data-data on a walled Chart or leaves embedded source attributes on an unknown node type.
  test("allowlist sanitizer flattens walled Charts and unknown custom nodes on copy and drag (D2)", () => {
    storeState.documents = [secretDoc, openDoc];
    storeState.settings = { language: "en" };

    const CustomSourceWidget = Node.create({
      name: "customSourceWidget",
      group: "block",
      atom: true,
      selectable: true,
      addAttributes() {
        return {
          payload: {
            default: null,
            renderHTML: (attrs: Record<string, unknown>) =>
              attrs.payload ? { "data-payload": JSON.stringify(attrs.payload) } : {},
          },
        };
      },
      renderHTML({ HTMLAttributes }) {
        return [
          "div",
          { ...HTMLAttributes, "data-type": "customSourceWidget" },
          "Visible Widget Summary",
        ];
      },
      renderText() {
        return "Visible Widget Summary";
      },
    });

    const walledChartFigure = workbookFigure(secretCitation, "$914,200", 914200, "$914,200");
    const content: JSONContent = {
      type: "doc",
      content: [
        {
          type: CHART_NODE,
          attrs: {
            kind: "bar",
            title: "Quarterly Debt Chart",
            drawn: [0],
            data: {
              labelHeading: "Period",
              series: ["Debt"],
              rows: [
                {
                  label: "Q3",
                  values: [
                    {
                      value: 914200,
                      shown: "$914,200",
                      unit: { kind: "currency", code: "USD" },
                      scale: 1,
                      citation: secretCitation,
                      citations: [secretCitation],
                      figure: {
                        id: "fig-chart-secret",
                        figure: walledChartFigure,
                        analysisId: null,
                      },
                      from: { kind: "cell", row: 1, column: 1 },
                    },
                  ],
                },
              ],
            },
            source: { kind: "table", blockId: "tbl-1" },
          },
        },
        {
          type: "customSourceWidget",
          attrs: {
            payload: {
              documentId: secretDoc.id,
              documentName: "Secret Ledger",
              quote: "Secret revenue was $914,200.",
            },
          },
        },
      ],
    };

    const editor = mountEditor({
      content,
      extraExtensions: [CustomSourceWidget],
    });

    storeState.library = {
      groups: [{ id: "wall-1", name: "Vault", parentId: null, keepInside: true }],
      documentWalls: { [secretDoc.id]: { wallId: "wall-1", byUser: true } },
    };

    const fullSlice = editor.state.doc.slice(0, editor.state.doc.content.size);
    const copied = editor.view.serializeForClipboard(fullSlice);
    const html = copied.dom.innerHTML;
    expect(html).not.toContain("Quarterly Debt Chart");
    expect(html).toContain("Kept inside Vault");
    // Default deny: unknown custom node is dropped completely (never flattened to rendered text).
    expect(html).not.toContain("Visible Widget Summary");
    expect(html).not.toContain("data-data");
    expect(html).not.toContain("data-payload");
    expect(html).not.toContain("Secret Ledger");
    expect(html).not.toContain(secretDoc.id);
    expect(html).not.toContain("SecretSheet");
    expect(html).not.toContain("Secret revenue was");
    expect(copied.text).not.toContain("Quarterly Debt Chart");
    expect(copied.text).toContain("Kept inside Vault");
    expect(copied.text).not.toContain("Visible Widget Summary");
    expect(copied.text).not.toContain("Secret Ledger");
    expect(copied.text).not.toContain("p. 1");

    // Drag path exercises the exact same default-deny sanitizer.
    editor.commands.selectAll();
    const origPosAtCoords = editor.view.posAtCoords.bind(editor.view);
    editor.view.posAtCoords = () => ({ pos: 1, inside: 0 });
    const dragged: Record<string, string> = {};
    const ViewEvent = editor.view.dom.ownerDocument.defaultView?.Event ?? Event;
    const dragEvent = new ViewEvent("dragstart", { bubbles: true, cancelable: true }) as DragEvent;
    Object.defineProperty(dragEvent, "clientX", { value: 1 });
    Object.defineProperty(dragEvent, "clientY", { value: 1 });
    Object.defineProperty(dragEvent, "dataTransfer", {
      value: {
        files: [],
        items: [],
        types: [],
        clearData: () => {},
        setData: (type: string, value: string) => {
          dragged[type] = value;
        },
        setDragImage: () => {},
      },
    });
    try {
      editor.view.dom.dispatchEvent(dragEvent);
    } finally {
      editor.view.posAtCoords = origPosAtCoords;
    }
    const dragHtml = dragged["text/html"] ?? "";
    expect(dragHtml).not.toContain("Quarterly Debt Chart");
    expect(dragHtml).toContain("Kept inside Vault");
    expect(dragHtml).not.toContain("Visible Widget Summary");
    expect(dragHtml).not.toContain("data-data");
    expect(dragHtml).not.toContain("data-payload");
    expect(dragHtml).not.toContain("Secret Ledger");
    expect(dragHtml).not.toContain("SecretSheet");

    // Open Library positive control: with no wall, copy matches `main` untouched.
    storeState.library = { groups: [], documentWalls: {} };
    const openCopy = editor.view.serializeForClipboard(fullSlice);
    expect(openCopy.dom.innerHTML).toContain("Quarterly Debt Chart");
    expect(openCopy.dom.innerHTML).toContain("data-data");
    expect(openCopy.dom.innerHTML).toContain("Visible Widget Summary");
  });

  // protects=walled DocumentChips and ComparisonRows are flattened/redacted on copy while open ones stay intact (#4059, D2); fails_when=a walled DocumentChip or ComparisonRow leaks documentId or documentName into clipboard HTML or text.
  test("redacts walled DocumentChips and ComparisonRows on copy while keeping open ones (D2)", () => {
    storeState.documents = [secretDoc, openDoc];
    storeState.settings = { language: "en" };
    storeState.library = {
      groups: [{ id: "wall-1", name: "Vault", parentId: null, keepInside: true }],
      documentWalls: { [secretDoc.id]: { wallId: "wall-1", byUser: true } },
    };

    const content: JSONContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "See " },
            {
              type: DOCUMENT_CHIP_NODE,
              attrs: { documentId: secretDoc.id, name: "Secret Ledger" },
            },
            { type: "text", text: " and " },
            {
              type: DOCUMENT_CHIP_NODE,
              attrs: { documentId: openDoc.id, name: "Open Report" },
            },
          ],
        },
        {
          type: COMPARISON_TABLE_NODE,
          attrs: { title: "Audit" },
          content: [
            {
              type: COMPARISON_ROW_NODE,
              attrs: { documentId: secretDoc.id, documentName: "Secret Ledger" },
              content: [
                {
                  type: COMPARISON_CELL_NODE,
                  attrs: { questionId: "q-1", status: "done" },
                  content: [{ type: "paragraph", content: [{ type: "text", text: "Cell A" }] }],
                },
              ],
            },
            {
              type: COMPARISON_ROW_NODE,
              attrs: { documentId: openDoc.id, documentName: "Open Report" },
              content: [
                {
                  type: COMPARISON_CELL_NODE,
                  attrs: { questionId: "q-1", status: "done" },
                  content: [{ type: "paragraph", content: [{ type: "text", text: "Cell B" }] }],
                },
              ],
            },
          ],
        },
      ],
    };

    const editor = mountEditor({ content });
    const copied = editor.view.serializeForClipboard(
      editor.state.doc.slice(0, editor.state.doc.content.size),
    );
    const html = copied.dom.innerHTML;
    expect(html).not.toContain("Secret Ledger");
    expect(html).not.toContain(secretDoc.id);
    expect(html).not.toContain("Audit");
    expect(html).not.toContain("Cell A");
    expect(html).toContain('data-document-name="Kept inside Vault"');
    expect(html).toContain("Open Report");
    expect(html).toContain(openDoc.id);
    expect(html).toContain("Cell B");
    expect(copied.text).not.toContain("Secret Ledger");
    expect(copied.text).not.toContain("Cell A");
    expect(copied.text).toContain("Kept inside Vault");
  });

  // protects=Copy formula (CalculatedFigureView / ChartValueFigure) and Answer copy (AnswerView) route through the single gated clipboard module so walled formulas, sheets, quotes, and source names never reach the clipboard (#4059, D3); fails_when=Copy formula writes a walled workbook/formula expression or Answer copy writes raw node.textContent.
  test("gates Copy formula and Answer copy through src/renderer/src/clipboard.ts (D3)", async () => {
    storeState.documents = [secretDoc, openDoc];
    storeState.minds = [
      { id: "mind-outside", folderId: null },
      { id: "mind-inside", folderId: "wall-1" },
    ];
    storeState.settings = { language: "en" };

    const writtenTexts: string[] = [];
    const writtenItems: Record<string, string>[] = [];
    vi.stubGlobal("navigator", {
      userAgent: "",
      platform: "",
      maxTouchPoints: 0,
      clipboard: {
        writeText: async (text: string) => {
          writtenTexts.push(text);
        },
        write: async (items: { types: string[]; getType: (t: string) => Promise<Blob> }[]) => {
          for (const item of items) {
            const entry: Record<string, string> = {};
            for (const type of item.types) {
              entry[type] = await (await item.getType(type)).text();
            }
            writtenItems.push(entry);
          }
        },
      },
    });
    vi.stubGlobal(
      "ClipboardItem",
      class {
        readonly types: string[];
        constructor(private readonly data: Record<string, Blob>) {
          this.types = Object.keys(data);
        }
        async getType(type: string): Promise<Blob> {
          const blob = this.data[type];
          if (!blob) throw new Error(`Missing type ${type}`);
          return blob;
        }
      },
    );
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });

    const walledWorkbook = {
      id: "fig-wb-1",
      figure: workbookFigure(secretCitation, "$914,200", 914200, "$914,200"),
      analysisId: null,
    };
    const walledFormula = {
      id: "fig-fm-1",
      figure: formulaFigure(secretCitation, "$914,200", 914200, "$1,828,400"),
      analysisId: null,
    };
    const secretAnalysis = analysisFixture(secretCitation, "run-secret-d3", "$914,200");
    const ydoc = new Y.Doc();
    ydoc.getMap(MIND_FIGURE_RUNS_FIELD).set(secretAnalysis.run.id, secretAnalysis.run);
    onTestFinished(() => ydoc.destroy());

    // Under wall from outside Note: Copy formula writes ONLY visible shown value, never formula/sheet.
    storeState.library = {
      groups: [{ id: "wall-1", name: "Vault", parentId: null, keepInside: true }],
      documentWalls: { [secretDoc.id]: { wallId: "wall-1", byUser: true } },
    };
    await copyCalculatedFormula(walledWorkbook, null, "mind-outside");
    await copyCalculatedFormula(walledFormula, null, "mind-outside");
    await copyCalculatedFormula(
      { id: "fig-an-1", figure: secretAnalysis.figure, analysisId: secretAnalysis.run.id },
      ydoc,
      "mind-outside",
    );
    expect(writtenTexts).toEqual(["$914,200", "$1,828,400", "$914,200"]);

    // Missing Library fails closed too.
    writtenTexts.length = 0;
    storeState.library = null;
    await copyCalculatedFormula(walledWorkbook, null, "mind-outside");
    expect(writtenTexts).toEqual(["$914,200"]);

    // From a Note inside the same walled Folder, or in an open Library, full formula copies.
    writtenTexts.length = 0;
    storeState.library = {
      groups: [{ id: "wall-1", name: "Vault", parentId: null, keepInside: true }],
      documentWalls: { [secretDoc.id]: { wallId: "wall-1", byUser: true } },
    };
    await copyCalculatedFormula(walledWorkbook, null, "mind-inside");
    await copyCalculatedFormula(walledFormula, null, "mind-inside");
    expect(writtenTexts).toEqual(["=SUM(B2:B3)", "rev * 2"]);

    // AnswerView "answer.copy" (`copyEditorNode`) routes through CopyCitations allowlist sanitizer.
    writtenItems.length = 0;
    const editor = mountEditor({
      content: {
        type: "doc",
        content: [
          {
            type: ANSWER_BLOCK,
            attrs: { status: "done" },
            content: [
              {
                type: "paragraph",
                content: [
                  { type: "text", text: "Answer claim " },
                  {
                    type: CITATION_NODE,
                    attrs: {
                      ...secretCitation,
                      check: "contradicted",
                      verdict: "Secret Ledger contradicts claim ($914,200).",
                      verdictDocuments: [secretDoc.id],
                    },
                  },
                ],
              },
            ],
          },
        ],
      },
      folderId: null,
    });
    const answerNode = editor.state.doc.firstChild;
    expect(answerNode?.type.name).toBe(ANSWER_BLOCK);
    if (answerNode) {
      await copyEditorNode(editor, answerNode);
    }
    expect(writtenItems).toHaveLength(1);
    const copiedHtml = writtenItems[0]?.["text/html"] ?? "";
    const copiedPlain = writtenItems[0]?.["text/plain"] ?? "";
    expect(copiedHtml).toContain("Answer claim");
    expect(copiedHtml).toContain("Kept inside Vault");
    expect(copiedHtml).not.toContain("Secret Ledger");
    expect(copiedHtml).not.toContain("$914,200");
    expect(copiedHtml).not.toContain("p. 1");
    expect(copiedPlain).toContain("Answer claim");
    expect(copiedPlain).toContain("Kept inside Vault");
    expect(copiedPlain).not.toContain("Secret Ledger");
    expect(copiedPlain).not.toContain("p. 1");
  });

  // protects=for every walled node, copy and drag enforce a per-attribute allowlist so only non-source/non-model structural attributes and the withheld Folder label survive — never data-message on a walled Comparison cell, data-kept-over on a walled Citation, or citationSupport/toolCalls/scope on Answer/Question (#4059, R1); fails_when=any walled ComparisonCell keeps data-message/data-resets-at/data-fill-id, any walled Citation keeps data-kept-over, or Answer/Question keeps source/model attributes on copy or drag.
  test("enforces a per-attribute allowlist on walled Comparison cells, Citations, Questions, and Answers on copy and drag (R1)", () => {
    storeState.documents = [secretDoc, openDoc];
    storeState.settings = { language: "en" };
    storeState.library = {
      groups: [{ id: "wall-1", name: "Vault", parentId: null, keepInside: true }],
      documentWalls: { [secretDoc.id]: { wallId: "wall-1", byUser: true } },
    };

    const content: JSONContent = {
      type: "doc",
      content: [
        {
          type: QUESTION_BLOCK,
          attrs: {
            providerId: "anthropic",
            modelId: "claude-sonnet",
            forcedSkill: "review",
            scopeFolderIds: ["wall-1"],
            scopeTagIds: ["tag-secret"],
            scopeDocumentIds: [secretDoc.id],
          },
          content: [{ type: "text", text: "Compare debt" }],
        },
        {
          type: ANSWER_BLOCK,
          attrs: {
            questionId: "q-block-1",
            providerId: "anthropic",
            modelId: "claude-sonnet",
            status: "done",
            errorKind: null,
            errorMessage: "Secret Ledger error text",
            errorResetsAt: "2026-12-05T00:00:00Z",
            errorSignInRoute: "anthropic",
            generatedHash: "gen-hash-secret",
            generatedMarks: true,
            citationSupport: {
              supported: 0,
              contradicted: 1,
              detail: "Secret Ledger says $914,200",
            },
            toolCalls: [{ name: "search", input: { query: "Secret Ledger" } }],
          },
          content: [
            {
              type: "paragraph",
              content: [
                { type: "text", text: "Claim " },
                {
                  type: CITATION_NODE,
                  attrs: {
                    ...secretCitation,
                    check: "found",
                    checkReason: "unsure-word",
                    unsure: ["914,200"],
                    pageChecked: true,
                    foundByCheck: true,
                    keptOver: "h-newer-secret-version",
                    verdict: "Secret Ledger confirms $914,200.",
                    verdictDocuments: [secretDoc.id],
                    id: "cite-walled-1",
                  },
                },
              ],
            },
          ],
        },
        {
          type: COMPARISON_TABLE_NODE,
          attrs: {
            title: "Debt Audit",
            questions: [
              { id: "col-1", text: "Q3 debt?" },
              { id: "col-2", text: "Scale check?" },
            ],
          },
          content: [
            {
              type: COMPARISON_ROW_NODE,
              attrs: { documentId: secretDoc.id, documentName: "Secret Ledger" },
              content: [
                {
                  type: COMPARISON_CELL_NODE,
                  attrs: {
                    questionId: "col-1",
                    status: "failed",
                    edited: false,
                    fillId: "fill-secret-1",
                    problem: "not-found",
                    message: "Secret Ledger does not disclose Q3 debt of $914,200.",
                    resetsAt: "2026-12-05T00:00:00Z",
                  },
                  content: [{ type: "paragraph" }],
                },
                {
                  type: COMPARISON_CELL_NODE,
                  attrs: {
                    questionId: "col-2",
                    status: "failed",
                    edited: false,
                    fillId: "fill-secret-2",
                    problem: "scale-changed",
                    message: "$914.2 million",
                  },
                  content: [{ type: "paragraph" }],
                },
              ],
            },
            {
              type: COMPARISON_ROW_NODE,
              attrs: { documentId: openDoc.id, documentName: "Open Report" },
              content: [
                {
                  type: COMPARISON_CELL_NODE,
                  attrs: {
                    questionId: "col-1",
                    status: "failed",
                    edited: false,
                    problem: "not-found",
                    message: "Open Report omits Q3 debt.",
                  },
                  content: [{ type: "paragraph" }],
                },
                {
                  type: COMPARISON_CELL_NODE,
                  attrs: {
                    questionId: "col-2",
                    status: "done",
                    edited: true,
                  },
                  content: [{ type: "paragraph", content: [{ type: "text", text: "$100,000" }] }],
                },
              ],
            },
          ],
        },
      ],
    };

    const editor = mountEditor({ content });
    const fullSlice = editor.state.doc.slice(0, editor.state.doc.content.size);
    const copied = editor.view.serializeForClipboard(fullSlice);
    const html = copied.dom.innerHTML;

    // Walled ComparisonTable drops title/instruction/questions when any row is walled;
    // walled ComparisonRow keeps only withheld Folder label; walled ComparisonCells drop data-message,
    // data-resets-at, data-fill-id, data-question-id, and cell text.
    const tableEl = copied.dom.querySelector(`table[data-type="${COMPARISON_TABLE_NODE}"]`);
    expect(tableEl?.getAttribute("data-title")).toBeNull();
    expect(tableEl?.getAttribute("data-questions")).toBeNull();
    expect(tableEl?.getAttribute("data-instruction")).toBeNull();
    expect(html).not.toContain("Debt Audit");
    expect(html).not.toContain("Q3 debt?");
    const rows = [...copied.dom.querySelectorAll(`tr[data-type="${COMPARISON_ROW_NODE}"]`)];
    expect(rows).toHaveLength(2);
    const walledRow = rows[0];
    const openRow = rows[1];
    expect(walledRow?.getAttribute("data-document-id")).toBeNull();
    expect(walledRow?.getAttribute("data-document-name")).toBe("Kept inside Vault");
    const walledCells = [
      ...(walledRow?.querySelectorAll(`td[data-type="${COMPARISON_CELL_NODE}"]`) ?? []),
    ];
    expect(walledCells).toHaveLength(2);
    for (const cell of walledCells) {
      expect(cell.getAttribute("data-message")).toBeNull();
      expect(cell.getAttribute("data-resets-at")).toBeNull();
      expect(cell.getAttribute("data-fill-id")).toBeNull();
      expect(cell.getAttribute("data-question-id")).toBeNull();
      expect(cell.getAttribute("data-status")).toBe("failed");
      expect(cell.getAttribute("data-problem")).toBeTruthy();
    }
    expect(html).not.toContain("does not disclose Q3 debt");
    expect(html).not.toContain("$914.2 million");
    expect(html).not.toContain("fill-secret");
    expect(html).not.toContain("2026-12-05");
    // Open ComparisonRow keeps its verified open Document identity and open cell prose, while
    // default-deny still drops non-User-authored free-text `data-message` under a wall.
    expect(openRow?.getAttribute("data-document-id")).toBe(openDoc.id);
    expect(openRow?.getAttribute("data-document-name")).toBe("Open Report");
    const openCells = [
      ...(openRow?.querySelectorAll(`td[data-type="${COMPARISON_CELL_NODE}"]`) ?? []),
    ];
    expect(openCells[0]?.getAttribute("data-message")).toBeNull();
    expect(openCells[1]?.textContent).toContain("$100,000");

    // Walled Citation drops data-kept-over, data-citation-id, and every non-allowlisted attribute.
    const citeSpan = copied.dom.querySelector(`span[data-type="${CITATION_NODE}"]`);
    expect(citeSpan).not.toBeNull();
    expect(citeSpan?.getAttribute("data-kept-over")).toBeNull();
    expect(citeSpan?.getAttribute("data-unsure")).toBeNull();
    expect(citeSpan?.getAttribute("data-check-reason")).toBeNull();
    expect(citeSpan?.getAttribute("data-document-name")).toBeNull();
    expect(citeSpan?.getAttribute("data-citation-id")).toBeNull();
    expect(citeSpan?.getAttribute("data-page-checked")).toBe("true");
    expect(citeSpan?.getAttribute("data-found-by-check")).toBe("true");
    expect(html).not.toContain("h-newer-secret-version");
    expect(html).not.toContain("cite-walled-1");

    // Sanitized slice strips non-allowlisted attributes on Question and Answer nodes too.
    const transformed = copied.slice;
    const questionNode = transformed.content.child(0);
    expect(questionNode.type.name).toBe(QUESTION_BLOCK);
    expect(questionNode.attrs.providerId).toBeNull();
    expect(questionNode.attrs.modelId).toBeNull();
    expect(questionNode.attrs.forcedSkill).toBeNull();
    expect(questionNode.attrs.scopeFolderIds).toBeNull();
    expect(questionNode.attrs.scopeTagIds).toBeNull();
    expect(questionNode.attrs.scopeDocumentIds).toBeNull();

    const answerNode = transformed.content.child(1);
    expect(answerNode.type.name).toBe(ANSWER_BLOCK);
    expect(answerNode.attrs.status).toBe("done");
    expect(answerNode.attrs.generatedMarks).toBe(true);
    expect(answerNode.attrs.toolCalls).toBeNull();
    expect(answerNode.attrs.errorMessage).toBeNull();
    expect(answerNode.attrs.errorResetsAt).toBeNull();
    expect(answerNode.attrs.errorSignInRoute).toBeNull();
    expect(answerNode.attrs.citationSupport).toBeNull();
    expect(answerNode.attrs.generatedHash).toBeNull();

    // Drag path also strips data-message and data-kept-over on dataTransfer.
    editor.commands.selectAll();
    const origPosAtCoords = editor.view.posAtCoords.bind(editor.view);
    editor.view.posAtCoords = () => ({ pos: 1, inside: 0 });
    const dragged: Record<string, string> = {};
    const ViewEvent = editor.view.dom.ownerDocument.defaultView?.Event ?? Event;
    const dragEvent = new ViewEvent("dragstart", { bubbles: true, cancelable: true }) as DragEvent;
    Object.defineProperty(dragEvent, "clientX", { value: 1 });
    Object.defineProperty(dragEvent, "clientY", { value: 1 });
    Object.defineProperty(dragEvent, "dataTransfer", {
      value: {
        files: [],
        items: [],
        types: [],
        clearData: () => {},
        setData: (type: string, value: string) => {
          dragged[type] = value;
        },
        setDragImage: () => {},
      },
    });
    try {
      editor.view.dom.dispatchEvent(dragEvent);
    } finally {
      editor.view.posAtCoords = origPosAtCoords;
    }
    const dragHtml = dragged["text/html"] ?? "";
    expect(dragHtml).toContain('data-document-name="Kept inside Vault"');
    expect(dragHtml).not.toContain("does not disclose Q3 debt");
    expect(dragHtml).not.toContain("$914.2 million");
    expect(dragHtml).not.toContain("h-newer-secret-version");
    expect(dragHtml).not.toContain("fill-secret");
    expect(dragHtml).not.toContain("Debt Audit");
    expect(dragHtml).not.toContain("cite-walled-1");
    expect(dragHtml).not.toContain("Open Report omits Q3 debt.");
    expect(dragHtml).toContain("$100,000");

    // Standalone ComparisonCell slice (without its enclosing ComparisonRow) fails closed under a wall.
    let standaloneCellPos = -1;
    let standaloneCellSize = 0;
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === COMPARISON_CELL_NODE && standaloneCellPos < 0) {
        standaloneCellPos = pos;
        standaloneCellSize = node.nodeSize;
        return false;
      }
      return true;
    });
    expect(standaloneCellPos).toBeGreaterThan(0);
    const cellOnlyCopy = editor.view.serializeForClipboard(
      editor.state.doc.slice(standaloneCellPos, standaloneCellPos + standaloneCellSize),
    );
    expect(cellOnlyCopy.dom.innerHTML).not.toContain("data-message");
    expect(cellOnlyCopy.dom.innerHTML).not.toContain("does not disclose Q3 debt");
    expect(cellOnlyCopy.dom.innerHTML).not.toContain("data-resets-at");
    expect(cellOnlyCopy.dom.innerHTML).not.toContain("data-fill-id");
    expect(cellOnlyCopy.dom.innerHTML).not.toContain("data-question-id");
    expect(cellOnlyCopy.dom.innerHTML).not.toContain("col-1");
  });

  // protects=copying a walled calculated figure keeps only the sanitized form on the system clipboard, restores the original figure when pasted back into the SAME Note (including Analysis figures), and pastes only the sanitized form into another Note or when the clipboard changed in between (#4059, R2); fails_when=same-Note paste loses the walled figure, system clipboard carries the original figure, another Note restores the figure, or a changed clipboard still restores it.
  test("restores walled calculated figures on same-Note paste while keeping system clipboard and other-Note pastes sanitized (R2)", async () => {
    storeState.documents = [secretDoc, openDoc];
    storeState.settings = { language: "en" };
    storeState.reportError.mockClear();
    storeState.library = {
      groups: [{ id: "wall-1", name: "Vault", parentId: null, keepInside: true }],
      documentWalls: { [secretDoc.id]: { wallId: "wall-1", byUser: true } },
    };

    const secretAnalysis = analysisFixture(secretCitation, "run-secret-r2", "$914,200");
    const ydocA = new Y.Doc();
    ydocA.getMap(MIND_FIGURE_RUNS_FIELD).set(secretAnalysis.run.id, secretAnalysis.run);
    const ydocB = new Y.Doc();
    onTestFinished(() => {
      ydocA.destroy();
      ydocB.destroy();
    });

    const noteAContent: JSONContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Formula " },
            {
              type: CALCULATED_FIGURE_NODE,
              attrs: {
                id: "fig-formula-r2",
                figure: formulaFigure(secretCitation, "$914,200", 914200, "$1,828,400"),
                analysisId: null,
                claimCheck: { id: "chk-old", state: "supported", text: "$1,828,400" },
              },
            },
            { type: "text", text: " Analysis " },
            {
              type: CALCULATED_FIGURE_NODE,
              attrs: {
                id: "fig-analysis-r2",
                figure: secretAnalysis.figure,
                analysisId: secretAnalysis.run.id,
              },
            },
          ],
        },
        { type: "paragraph", content: [{ type: "text", text: "Paste target: " }] },
      ],
    };

    const editorA = mountEditor({
      content: noteAContent,
      runs: [secretAnalysis.run],
      folderId: null,
      mindId: "mind-a",
      extraExtensions: [FigureEvidence.configure({ doc: ydocA })],
    });
    const hostDoc = editorA.view.dom.ownerDocument;
    const editorASameNote = new Editor({
      element: hostDoc.createElement("div") as unknown as HTMLElement,
      editorProps: { handleScrollToSelection: () => true },
      extensions: [
        ...noteExtensions(),
        FigureEvidence.configure({ doc: ydocA }),
        CopyCitations.configure({
          figureRuns: () => [secretAnalysis.run],
          folderId: () => null,
          mindId: () => "mind-a",
        }),
      ],
      content: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: "Pane 2: " }] }],
      },
    });
    const editorB = new Editor({
      element: hostDoc.createElement("div") as unknown as HTMLElement,
      editorProps: { handleScrollToSelection: () => true },
      extensions: [
        ...noteExtensions(),
        FigureEvidence.configure({ doc: ydocB }),
        CopyCitations.configure({
          figureRuns: () => [],
          folderId: () => null,
          mindId: () => "mind-b",
        }),
      ],
      content: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: "Other: " }] }],
      },
    });
    onTestFinished(() => {
      editorASameNote.destroy();
      editorB.destroy();
    });

    const makeClipboard = (initial: Record<string, string> = {}) => {
      const bag: Record<string, string> = { ...initial };
      return {
        bag,
        data: {
          clearData: () => {
            for (const key of Object.keys(bag)) delete bag[key];
          },
          getData: (type: string) => bag[type] ?? "",
          setData: (type: string, value: string) => {
            bag[type] = value;
          },
          files: [],
          items: [],
          types: Object.keys(bag),
        },
      };
    };

    const ViewEvent = hostDoc.defaultView?.Event ?? Event;
    const fireClipboard = (
      editor: Editor,
      type: "copy" | "cut" | "paste",
      clipboardData: ReturnType<typeof makeClipboard>["data"],
    ) => {
      const event = new ViewEvent(type, { bubbles: true, cancelable: true }) as ClipboardEvent;
      Object.defineProperty(event, "clipboardData", { value: clipboardData });
      editor.view.dom.dispatchEvent(event);
    };

    const figureNodesIn = (editor: Editor) => {
      const found: { id: unknown; analysisId: unknown; shown: string; claimCheck: unknown }[] = [];
      editor.state.doc.descendants((node) => {
        if (node.type.name === CALCULATED_FIGURE_NODE) {
          found.push({
            id: node.attrs.id,
            analysisId: node.attrs.analysisId,
            shown: (node.attrs.figure as CalculatedFigure | null)?.shown ?? "",
            claimCheck: node.attrs.claimCheck,
          });
        }
        return true;
      });
      return found;
    };

    // 1. Copy the first paragraph (formula + Analysis walled figures) from Note A.
    const firstParaEnd = editorA.state.doc.child(0).nodeSize - 1;
    editorA.commands.setTextSelection({ from: 1, to: firstParaEnd });
    const clipboard = makeClipboard();
    fireClipboard(editorA, "copy", clipboard.data);

    // System clipboard holds ONLY the sanitized form — never the original figure or run.
    const sysHtml = clipboard.bag["text/html"] ?? "";
    const sysPlain = clipboard.bag["text/plain"] ?? "";
    expect(sysHtml).toContain("$1,828,400");
    expect(sysHtml).toContain("$914,200");
    expect(sysHtml).not.toContain("data-figure");
    expect(sysHtml).not.toContain("Secret Ledger");
    expect(sysHtml).not.toContain(secretDoc.id);
    expect(sysHtml).not.toContain("run-secret-r2");
    expect(sysHtml).not.toContain(FIGURE_RUNS_ATTRIBUTE);
    expect(sysPlain).not.toContain("Secret Ledger");

    // 2. Paste into ANOTHER Note B -> receives ONLY the sanitized form, zero calculatedFigure nodes.
    editorB.commands.setTextSelection(editorB.state.doc.content.size - 1);
    fireClipboard(editorB, "paste", clipboard.data);
    expect(figureNodesIn(editorB)).toHaveLength(0);
    expect(editorB.getText()).toContain("$1,828,400");
    expect(editorB.getText()).toContain("$914,200");
    expect(JSON.stringify(editorB.getJSON())).not.toContain("Secret Ledger");
    expect(JSON.stringify(editorB.getJSON())).not.toContain("run-secret-r2");

    // 3. Paste into the SAME Note A (macOS <meta charset='utf-8'> wrapper) -> restores BOTH figures with fresh IDs, no old claimCheck, and no FigureEvidence error.
    const macClipboard = makeClipboard({
      "text/html": `<meta charset='utf-8'>${sysHtml}`,
      "text/plain": sysPlain,
    });
    editorA.commands.setTextSelection(editorA.state.doc.content.size - 1);
    fireClipboard(editorA, "paste", macClipboard.data);
    expect(storeState.reportError).not.toHaveBeenCalled();
    const figuresAfterSamePaste = figureNodesIn(editorA);
    expect(figuresAfterSamePaste).toHaveLength(4);
    expect(figuresAfterSamePaste.filter((f) => f.shown === "$1,828,400")).toHaveLength(2);
    expect(figuresAfterSamePaste.filter((f) => f.analysisId === "run-secret-r2")).toHaveLength(2);
    expect(new Set(figuresAfterSamePaste.map((f) => f.id)).size).toBe(4);
    const pastedFormula = figuresAfterSamePaste.find(
      (f) => f.shown === "$1,828,400" && f.id !== "fig-formula-r2",
    );
    expect(pastedFormula?.claimCheck).toBeNull();

    // 3b. Paste with Windows CF_HTML wrapper into a second view of the SAME Note (`mind-a`) restores cleanly across Schema instances.
    const winClipboard = makeClipboard({
      "text/html": `<html>\r\n<body>\r\n<!--StartFragment-->${sysHtml}<!--EndFragment-->\r\n</body>\r\n</html>`,
      "text/plain": sysPlain.replace(/\n/g, "\r\n"),
    });
    editorASameNote.commands.setTextSelection(editorASameNote.state.doc.content.size - 1);
    fireClipboard(editorASameNote, "paste", winClipboard.data);
    expect(figureNodesIn(editorASameNote)).toHaveLength(2);

    // 4. NodeSelection single walled figure copy + paste into SAME Note A restores; cut + paste into SAME Note A also restores.
    const findFormulaPos = (editor: Editor, id: string) => {
      let found = -1;
      editor.state.doc.descendants((node, pos) => {
        if (node.type.name === CALCULATED_FIGURE_NODE && node.attrs.id === id) {
          found = pos;
          return false;
        }
        return true;
      });
      return found;
    };
    const singleFigPos = findFormulaPos(editorA, "fig-formula-r2");
    expect(singleFigPos).toBeGreaterThan(0);
    editorA.view.dispatch(
      editorA.state.tr.setSelection(NodeSelection.create(editorA.state.doc, singleFigPos)),
    );
    const singleClip = makeClipboard();
    fireClipboard(editorA, "copy", singleClip.data);
    expect(singleClip.bag["text/html"]).not.toContain("data-figure");
    expect(singleClip.bag["text/plain"]).toBe("$1,828,400");
    editorA.commands.setTextSelection(editorA.state.doc.content.size - 1);
    fireClipboard(editorA, "paste", singleClip.data);
    expect(figureNodesIn(editorA)).toHaveLength(5);

    // Cut the original formula figure -> clipboard holds ONLY sanitized text -> paste back into Note A restores it.
    const cutPos = findFormulaPos(editorA, "fig-formula-r2");
    editorA.view.dispatch(
      editorA.state.tr.setSelection(NodeSelection.create(editorA.state.doc, cutPos)),
    );
    const cutClip = makeClipboard();
    fireClipboard(editorA, "cut", cutClip.data);
    expect(cutClip.bag["text/html"]).not.toContain("data-figure");
    expect(figureNodesIn(editorA)).toHaveLength(4);
    editorA.commands.setTextSelection(editorA.state.doc.content.size - 1);
    fireClipboard(editorA, "paste", cutClip.data);
    expect(figureNodesIn(editorA)).toHaveLength(5);

    // 5. External plain-text copy changed the clipboard in between -> NO restore in Note A.
    const changedClip = makeClipboard({ "text/plain": "$1,828,400" });
    editorA.commands.setTextSelection(editorA.state.doc.content.size - 1);
    fireClipboard(editorA, "paste", changedClip.data);
    expect(figureNodesIn(editorA)).toHaveLength(5);

    // 6. Programmatic clipboard write (`writeClipboardText`) invalidates last internal copy -> replaying old clipboard does NOT restore.
    const remainingFormula = figureNodesIn(editorA).find((f) => f.shown === "$1,828,400");
    const replayPos = findFormulaPos(editorA, String(remainingFormula?.id ?? ""));
    editorA.view.dispatch(
      editorA.state.tr.setSelection(NodeSelection.create(editorA.state.doc, replayPos)),
    );
    const replayClip = makeClipboard();
    fireClipboard(editorA, "copy", replayClip.data);
    vi.stubGlobal("navigator", {
      userAgent: "",
      platform: "",
      maxTouchPoints: 0,
      clipboard: { writeText: async () => {} },
    });
    await writeClipboardText("outside");
    editorA.commands.setTextSelection(editorA.state.doc.content.size - 1);
    fireClipboard(editorA, "paste", replayClip.data);
    expect(figureNodesIn(editorA)).toHaveLength(5);
  });

  // protects=generic schema-wide canary test: for every node and mark type in the Note schema, filling every attribute and walled/unproven text slot with a canary string from a withheld Document leaks the canary into neither clipboard HTML, clipboard plain text, drag dataTransfer, nor the sanitized ProseMirror slice under a wall, while keeping plain User prose, plain User footnotes, open comparison tables, and walled calculatedFigure shown values readable (#4059, R1); fails_when=any schema node or mark attribute or walled/unproven text slot leaks the canary string.
  test("schema-wide canary: no node or mark attribute or walled/unproven text slot leaks on copy, drag, or slice under a wall", () => {
    const CANARY = "CANARY_WITHHELD_SECRET_991";
    const secretCanaryDoc = {
      id: "doc-canary-secret",
      contentHash: "h-canary-secret",
      name: `${CANARY} Document`,
    };
    const secretCanaryCite = {
      passageId: `p-${CANARY}`,
      documentId: secretCanaryDoc.id,
      documentName: secretCanaryDoc.name,
      contentHash: secretCanaryDoc.contentHash,
      pageFrom: 7,
      pageTo: 7,
      location: { kind: "rows" as const, from: 1, to: 1, sheet: `Sheet-${CANARY}` },
      quote: `Quote ${CANARY} was $914,200.`,
      yourNoteAt: `note-${CANARY}`,
      check: "found" as const,
      checkReason: "quote-not-on-pages" as const,
      unsure: [CANARY],
      pageChecked: true as const,
      verdict: `Verdict ${CANARY}`,
      verdictDocuments: [secretCanaryDoc.id],
      quotedWords: { answer: [{ text: CANARY, found: false }], closest: null },
      keptOver: `kept-${CANARY}`,
      foundByCheck: true as const,
      id: `cite-id-${CANARY}`,
    };
    const canaryRun = analysisFixture(secretCanaryCite, `run-${CANARY}`, "$914,200");
    canaryRun.run.title = `Run ${CANARY}`;
    canaryRun.run.code = `result("total", 914200) # ${CANARY}`;

    storeState.documents = [secretCanaryDoc, openDoc];
    storeState.settings = { language: "en" };
    storeState.library = {
      groups: [{ id: "wall-1", name: "Vault", parentId: null, keepInside: true }],
      documentWalls: { [secretCanaryDoc.id]: { wallId: "wall-1", byUser: true } },
    };

    const schema = getSchema(noteExtensions());

    // Generic attribute filler: populates EVERY schema attribute key on a node or mark type with a
    // canary payload appropriate for that attribute's schema shape.
    const fillCanaryAttrs = (
      typeName: string,
      specAttrs: Record<string, { default?: unknown }> | undefined,
    ): Record<string, unknown> => {
      const attrs: Record<string, unknown> = {};
      for (const [key, spec] of Object.entries(specAttrs ?? {})) {
        if (key === "proposal") {
          attrs[key] = { kind: "insert", id: `prop-${CANARY}` };
        } else if (key === "claimCheck") {
          attrs[key] = { id: `chk-${CANARY}`, state: "contradicted", reason: CANARY, text: CANARY };
        } else if (key === "paragraphFormat") {
          attrs[key] = { align: CANARY, left: 12 };
        } else if (key === ANALYSIS_TABLE_ATTRIBUTE) {
          attrs[key] = { id: canaryRun.run.id, table: { result: `tbl-${CANARY}` } };
        } else if (key === "level") {
          attrs[key] = 2;
        } else if (key === "start" || key === "colspan" || key === "rowspan") {
          attrs[key] = 1;
        } else if (key === "colwidth") {
          attrs[key] = [100];
        } else if (
          key === "checked" ||
          key === "edited" ||
          key === "endnote" ||
          key === "continues"
        ) {
          attrs[key] = true;
        } else if (key === "width" || key === "height" || key === "size") {
          attrs[key] = 42;
        } else if (key === "src") {
          attrs[key] = `data:image/png;base64,${CANARY}`;
        } else if (key === "href") {
          attrs[key] = `https://example.com/${CANARY}`;
        } else if (key === "info") {
          attrs[key] = { comment: CANARY };
        } else if (
          key === "scopeFolderIds" ||
          key === "scopeTagIds" ||
          key === "scopeDocumentIds"
        ) {
          attrs[key] = [CANARY];
        } else if (key === "toolCalls" || key === "citationSupport") {
          attrs[key] = [{ detail: CANARY }];
        } else if (key === "questions") {
          attrs[key] = [
            { id: `q-${CANARY}`, text: `Question ${CANARY}`, label: `Label ${CANARY}` },
          ];
        } else if (key === "latex") {
          // User math formula stays readable outside walled containers; test non-latex attrs on math.
          attrs[key] = "x + 1";
        } else if (typeof spec.default === "boolean") {
          attrs[key] = true;
        } else {
          attrs[key] = `${typeName}-${key}-${CANARY}`;
        }
      }
      return attrs;
    };

    // Build marks covering EVERY mark type in the schema, with every mark attribute filled with CANARY.
    const allMarkNames = Object.keys(schema.marks);
    const nonExclusiveMarks: { type: string; attrs?: Record<string, unknown> }[] = [];
    const perMarkParagraphs: JSONContent[] = [];
    for (const [markName, markType] of Object.entries(schema.marks)) {
      const attrs = fillCanaryAttrs(markName, markType.spec.attrs);
      const markJson =
        Object.keys(attrs).length > 0 ? { type: markName, attrs } : { type: markName };
      nonExclusiveMarks.push(markJson);
      perMarkParagraphs.push({
        type: "paragraph",
        content: [{ type: "text", text: `Mark-${markName}`, marks: [markJson] }],
      });
    }

    const baseCanaryFigure = formulaFigure(secretCanaryCite, "$914,200", 914200, "$1,828,400");
    const canaryFormula = `rev_${CANARY} * 2`;
    const canaryFigure: CalculatedFigure = {
      ...baseCanaryFigure,
      label: `FigLabel-${CANARY}`,
      formula: canaryFormula,
      inputs: baseCanaryFigure.inputs.map((input) => ({
        ...input,
        name: `rev_${CANARY}`,
        label: `InputLabel-${CANARY}`,
      })),
      literals: [{ text: "2", value: 2, at: canaryFormula.indexOf("2") }],
      written: `Written-${CANARY}`,
    };

    // Unknown custom node types (both leaf atom and block container) to prove default-deny drops them.
    const UnknownCanaryLeaf = Node.create({
      name: "unknownCanaryLeaf",
      group: "block",
      atom: true,
      selectable: true,
      addAttributes() {
        return {
          payload: {
            default: null,
            renderHTML: (attrs: Record<string, unknown>) =>
              attrs.payload ? { "data-payload": String(attrs.payload) } : {},
          },
        };
      },
      renderHTML({ HTMLAttributes }) {
        return [
          "div",
          { ...HTMLAttributes, "data-type": "unknownCanaryLeaf" },
          `UnknownLeaf-${CANARY}`,
        ];
      },
      renderText() {
        return `UnknownLeaf-${CANARY}`;
      },
    });
    const UnknownCanaryContainer = Node.create({
      name: "unknownCanaryContainer",
      group: "block",
      content: "block+",
      addAttributes() {
        return {
          payload: {
            default: null,
            renderHTML: (attrs: Record<string, unknown>) =>
              attrs.payload ? { "data-payload": String(attrs.payload) } : {},
          },
        };
      },
      renderHTML({ HTMLAttributes }) {
        return ["section", { ...HTMLAttributes, "data-type": "unknownCanaryContainer" }, 0];
      },
    });

    // Cross-referenced open Citation: own Document is open, but every free-text field carries
    // CANARY AND `verdictDocuments` cross-references the walled Document.
    const crossRefOpenCite = {
      passageId: `p-open-${CANARY}`,
      documentId: openDoc.id,
      documentName: `SpoofedOpenName-${CANARY}`,
      contentHash: openDoc.contentHash,
      pageFrom: 2,
      pageTo: 2,
      location: { kind: "rows" as const, from: 2, to: 2, sheet: `OpenSheet-${CANARY}` },
      quote: `OpenQuote-${CANARY} was $100,000.`,
      yourNoteAt: `open-note-${CANARY}`,
      check: "contradicted" as const,
      checkReason: "quote-not-on-pages" as const,
      unsure: [CANARY],
      pageChecked: true as const,
      verdict: `CrossVerdict-${CANARY}`,
      verdictDocuments: [secretCanaryDoc.id],
      quotedWords: { answer: [{ text: CANARY, found: false }], closest: null },
      keptOver: `kept-open-${CANARY}`,
      foundByCheck: true as const,
      id: `cross-cite-${CANARY}`,
    };

    const openFigureFormula = `open_${CANARY} * 2`;
    const openFigureCite = { ...openCitation, quote: `OpenFigQuote-${CANARY} $100,000.` };
    const baseOpenFigure = formulaFigure(openFigureCite, "$100,000", 100000, "$200,000");
    const openCanaryFigure: CalculatedFigure = {
      ...baseOpenFigure,
      label: `OpenFigLabel-${CANARY}`,
      formula: openFigureFormula,
      inputs: baseOpenFigure.inputs.map((input) => ({
        ...input,
        name: `open_${CANARY}`,
        label: `OpenInputLabel-${CANARY}`,
      })),
      literals: [{ text: "2", value: 2, at: openFigureFormula.indexOf("2") }],
      written: `OpenWritten-${CANARY}`,
    };

    const nestedWalledInlines: JSONContent[] = [
      { type: CITATION_NODE, attrs: secretCanaryCite },
      {
        type: DOCUMENT_CHIP_NODE,
        attrs: { documentId: secretCanaryDoc.id, name: `NestedChip-${CANARY}` },
      },
      { type: "wordAtom", attrs: fillCanaryAttrs("wordAtom", schema.nodes.wordAtom?.spec.attrs) },
      { type: "image", attrs: fillCanaryAttrs("image", schema.nodes.image?.spec.attrs) },
    ];

    // Build blocks covering EVERY node type in schema.nodes with every attribute, nested container
    // children, cross-references between nodes, and unknown node types filled with CANARY.
    const coveredNodes = new Set<string>(["doc", "text"]);
    const record = (type: string) => {
      coveredNodes.add(type);
      return type;
    };

    const content: JSONContent = {
      type: "doc",
      content: [
        {
          type: record("noteTab"),
          attrs: fillCanaryAttrs("noteTab", schema.nodes.noteTab?.spec.attrs),
          content: [{ type: "text", text: `Tab-${CANARY}` }],
        },
        {
          type: record("heading"),
          attrs: fillCanaryAttrs("heading", schema.nodes.heading?.spec.attrs),
          content: [{ type: "text", text: "User heading" }],
        },
        {
          type: record("paragraph"),
          attrs: fillCanaryAttrs("paragraph", schema.nodes.paragraph?.spec.attrs),
          content: [
            { type: "text", text: "User prose " },
            {
              type: record(CITATION_NODE),
              attrs: {
                ...fillCanaryAttrs(CITATION_NODE, schema.nodes[CITATION_NODE]?.spec.attrs),
                ...secretCanaryCite,
              },
            },
            // Open Citation whose free-text attrs carry CANARY and whose `verdictDocuments` names the walled Document.
            {
              type: CITATION_NODE,
              attrs: crossRefOpenCite,
            },
            {
              type: record(DOCUMENT_CHIP_NODE),
              attrs: { documentId: secretCanaryDoc.id, name: `Chip-${CANARY}` },
            },
            // Open DocumentChip with spoofed CANARY name -> must resolve to live "Open Report".
            {
              type: DOCUMENT_CHIP_NODE,
              attrs: { documentId: openDoc.id, name: `OpenChipSpoof-${CANARY}` },
            },
            {
              type: record(CALCULATED_FIGURE_NODE),
              attrs: {
                id: `fig-${CANARY}`,
                figure: canaryFigure,
                analysisId: null,
                claimCheck: { id: `chk-${CANARY}`, reason: CANARY, text: CANARY },
                proposal: { kind: "insert", id: `prop-${CANARY}` },
              },
            },
            // Open CalculatedFigure carrying CANARY in label/formula/quote/written -> flattens to "$200,000".
            {
              type: CALCULATED_FIGURE_NODE,
              attrs: {
                id: `fig-open-${CANARY}`,
                figure: openCanaryFigure,
                analysisId: null,
              },
            },
            // Walled workbook text figure: its `shown` IS cell text read from a walled workbook (#4059).
            {
              type: CALCULATED_FIGURE_NODE,
              attrs: {
                id: `fig-wb-text-secret-${CANARY}`,
                figure: workbookTextFigure(secretCanaryCite, `WalledWorkbookText-${CANARY}`),
                analysisId: null,
              },
            },
            // Malformed calculatedFigure carrying CANARY in `shown` -> dropped by default deny.
            {
              type: CALCULATED_FIGURE_NODE,
              attrs: {
                id: `fig-malformed-${CANARY}`,
                figure: { shown: `MalformedFig-${CANARY}` },
                analysisId: null,
              },
            },
            // Open workbook text figure positive control: its shown text survives under an unrelated wall.
            {
              type: CALCULATED_FIGURE_NODE,
              attrs: {
                id: `fig-wb-text-open-${CANARY}`,
                figure: workbookTextFigure(openCitation, "OpenWorkbookText"),
                analysisId: null,
              },
            },
            {
              type: record("wordAtom"),
              attrs: fillCanaryAttrs("wordAtom", schema.nodes.wordAtom?.spec.attrs),
            },
            {
              type: record("image"),
              attrs: fillCanaryAttrs("image", schema.nodes.image?.spec.attrs),
            },
            {
              type: record("pageBreak"),
              attrs: fillCanaryAttrs("pageBreak", schema.nodes.pageBreak?.spec.attrs),
            },
            {
              type: record("missingNumber"),
              attrs: fillCanaryAttrs("missingNumber", schema.nodes.missingNumber?.spec.attrs),
            },
            {
              type: record("inlineMath"),
              attrs: fillCanaryAttrs("inlineMath", schema.nodes.inlineMath?.spec.attrs),
            },
            {
              type: record("hardBreak"),
              attrs: fillCanaryAttrs("hardBreak", schema.nodes.hardBreak?.spec.attrs),
            },
            // Walled footnote: both source attr and text around walled Citation carry CANARY.
            {
              type: record(FOOTNOTE_NODE),
              attrs: fillCanaryAttrs(FOOTNOTE_NODE, schema.nodes[FOOTNOTE_NODE]?.spec.attrs),
              content: [
                { type: "text", text: `FootnoteText-${CANARY} ` },
                { type: CITATION_NODE, attrs: secretCanaryCite },
              ],
            },
            // Footnote citing an open Citation whose `verdictDocuments` names the walled Document.
            {
              type: FOOTNOTE_NODE,
              attrs: { source: null, endnote: null },
              content: [
                { type: "text", text: `CrossFootnote-${CANARY} ` },
                { type: CITATION_NODE, attrs: crossRefOpenCite },
              ],
            },
            // Imported Word footnote (has `source` attr, no Citation): unproven origin is withheld.
            {
              type: FOOTNOTE_NODE,
              attrs: fillCanaryAttrs(FOOTNOTE_NODE, schema.nodes[FOOTNOTE_NODE]?.spec.attrs),
              content: [{ type: "text", text: `WordFootnote-${CANARY}` }],
            },
            // Plain User footnote (`source: null, endnote: null`, positive control: stays readable, id/proposal stripped).
            {
              type: FOOTNOTE_NODE,
              attrs: {
                ...fillCanaryAttrs(FOOTNOTE_NODE, schema.nodes[FOOTNOTE_NODE]?.spec.attrs),
                id: `plain-footnote-${CANARY}`,
                source: null,
                endnote: null,
              },
              content: [{ type: "text", text: "Plain user footnote" }],
            },
          ],
        },
        // Paragraph for partial selections from open prose INTO a footnote whose walled Citation
        // lies past the selection's end (or before the selection's start), plus open footnote control.
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Open lead " },
            {
              type: FOOTNOTE_NODE,
              attrs: { source: null, endnote: null },
              content: [
                { type: "text", text: `FootLead-${CANARY} ` },
                { type: CITATION_NODE, attrs: secretCanaryCite },
                { type: "text", text: ` FootTail-${CANARY}` },
              ],
            },
            { type: "text", text: " open trail " },
            {
              type: FOOTNOTE_NODE,
              attrs: { source: null, endnote: null },
              content: [
                { type: "text", text: "OpenFootLead " },
                { type: CITATION_NODE, attrs: openCitation },
              ],
            },
          ],
        },
        // Blocked Analysis table caption paragraph AND blocked Analysis table with canary cell text.
        {
          type: "paragraph",
          content: [
            { type: "text", text: `Caption-${CANARY}` },
            {
              type: record(ANALYSIS_TABLE_NODE),
              attrs: fillCanaryAttrs(
                ANALYSIS_TABLE_NODE,
                schema.nodes[ANALYSIS_TABLE_NODE]?.spec.attrs,
              ),
            },
          ],
        },
        {
          type: record("table"),
          attrs: fillCanaryAttrs("table", schema.nodes.table?.spec.attrs),
          content: [
            {
              type: record("tableRow"),
              attrs: fillCanaryAttrs("tableRow", schema.nodes.tableRow?.spec.attrs),
              content: [
                {
                  type: record("tableHeader"),
                  attrs: fillCanaryAttrs("tableHeader", schema.nodes.tableHeader?.spec.attrs),
                  content: [
                    {
                      type: "paragraph",
                      content: [{ type: "text", text: `AnalysisHdr-${CANARY}` }],
                    },
                  ],
                },
                {
                  type: record("tableCell"),
                  attrs: fillCanaryAttrs("tableCell", schema.nodes.tableCell?.spec.attrs),
                  content: [
                    {
                      type: "paragraph",
                      content: [{ type: "text", text: `AnalysisCell-${CANARY}` }],
                    },
                  ],
                },
              ],
            },
          ],
        },
        // Plain User table (no analysisTable binding) with nested walled inline nodes.
        {
          type: "table",
          content: [
            {
              type: "tableRow",
              content: [
                {
                  type: "tableHeader",
                  content: [{ type: "paragraph", content: [{ type: "text", text: "Header" }] }],
                },
                {
                  type: "tableCell",
                  content: [
                    {
                      type: "paragraph",
                      content: [{ type: "text", text: "Plain cell " }, ...nestedWalledInlines],
                    },
                  ],
                },
              ],
            },
          ],
        },
        // Walled Chart
        {
          type: record(CHART_NODE),
          attrs: {
            ...fillCanaryAttrs(CHART_NODE, schema.nodes[CHART_NODE]?.spec.attrs),
            kind: "bar",
            title: `ChartTitle-${CANARY}`,
            drawn: [0],
            source: { kind: "manual", note: CANARY },
            data: {
              labelHeading: `Axis-${CANARY}`,
              series: [`Series-${CANARY}`],
              rows: [
                {
                  label: `Row-${CANARY}`,
                  values: [
                    {
                      value: 914200,
                      shown: `Shown-${CANARY}`,
                      unit: { kind: "currency", code: "USD" },
                      scale: 1,
                      citation: secretCanaryCite,
                      from: { kind: "cell", row: 1, column: 1 },
                    },
                  ],
                },
              ],
            },
          },
        },
        // Open Chart under a wall (free-text title/labels/source carry CANARY -> dropped by default deny).
        {
          type: CHART_NODE,
          attrs: {
            kind: "bar",
            title: `OpenChartTitle-${CANARY}`,
            drawn: [0],
            source: { kind: "manual", note: `OpenChartSource-${CANARY}` },
            data: {
              labelHeading: `OpenAxis-${CANARY}`,
              series: [`OpenSeries-${CANARY}`],
              rows: [
                {
                  label: `OpenRow-${CANARY}`,
                  values: [
                    {
                      value: 100000,
                      shown: `OpenShown-${CANARY}`,
                      unit: { kind: "currency", code: "USD" },
                      scale: 1,
                      citation: openCitation,
                      from: { kind: "cell", row: 1, column: 1 },
                    },
                  ],
                },
              ],
            },
          },
        },
        {
          type: record("wordBlock"),
          attrs: fillCanaryAttrs("wordBlock", schema.nodes.wordBlock?.spec.attrs),
        },
        {
          type: record("picture"),
          attrs: fillCanaryAttrs("picture", schema.nodes.picture?.spec.attrs),
        },
        {
          type: record("tableOfContents"),
          attrs: fillCanaryAttrs("tableOfContents", schema.nodes.tableOfContents?.spec.attrs),
        },
        {
          type: record("horizontalRule"),
          attrs: fillCanaryAttrs("horizontalRule", schema.nodes.horizontalRule?.spec.attrs),
        },
        {
          type: record("blockMath"),
          attrs: fillCanaryAttrs("blockMath", schema.nodes.blockMath?.spec.attrs),
        },
        {
          type: record("blockquote"),
          attrs: fillCanaryAttrs("blockquote", schema.nodes.blockquote?.spec.attrs),
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "User quote " }, ...nestedWalledInlines],
            },
          ],
        },
        {
          type: record("codeBlock"),
          attrs: fillCanaryAttrs("codeBlock", schema.nodes.codeBlock?.spec.attrs),
          content: [{ type: "text", text: "const x = 1;" }],
        },
        {
          type: record("bulletList"),
          attrs: fillCanaryAttrs("bulletList", schema.nodes.bulletList?.spec.attrs),
          content: [
            {
              type: record("listItem"),
              attrs: fillCanaryAttrs("listItem", schema.nodes.listItem?.spec.attrs),
              content: [
                {
                  type: "paragraph",
                  content: [{ type: "text", text: "Bullet item " }, ...nestedWalledInlines],
                },
              ],
            },
          ],
        },
        {
          type: record("orderedList"),
          attrs: fillCanaryAttrs("orderedList", schema.nodes.orderedList?.spec.attrs),
          content: [
            {
              type: "listItem",
              content: [
                {
                  type: "paragraph",
                  content: [{ type: "text", text: "Ordered item " }, ...nestedWalledInlines],
                },
              ],
            },
          ],
        },
        {
          type: record("taskList"),
          attrs: fillCanaryAttrs("taskList", schema.nodes.taskList?.spec.attrs),
          content: [
            {
              type: record("taskItem"),
              attrs: fillCanaryAttrs("taskItem", schema.nodes.taskItem?.spec.attrs),
              content: [
                {
                  type: "paragraph",
                  content: [{ type: "text", text: "Task item " }, ...nestedWalledInlines],
                },
              ],
            },
          ],
        },
        {
          type: record(QUESTION_BLOCK),
          attrs: fillCanaryAttrs(QUESTION_BLOCK, schema.nodes[QUESTION_BLOCK]?.spec.attrs),
          content: [{ type: "text", text: "User question" }],
        },
        {
          type: record(ANSWER_BLOCK),
          attrs: fillCanaryAttrs(ANSWER_BLOCK, schema.nodes[ANSWER_BLOCK]?.spec.attrs),
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "Answer body " }, ...nestedWalledInlines],
            },
          ],
        },
        // Walled ComparisonTable (nested blockquote & paragraph inside walled cell carry CANARY).
        {
          type: record(COMPARISON_TABLE_NODE),
          attrs: fillCanaryAttrs(
            COMPARISON_TABLE_NODE,
            schema.nodes[COMPARISON_TABLE_NODE]?.spec.attrs,
          ),
          content: [
            {
              type: record(COMPARISON_ROW_NODE),
              attrs: { documentId: secretCanaryDoc.id, documentName: `RowDoc-${CANARY}` },
              content: [
                {
                  type: record(COMPARISON_CELL_NODE),
                  attrs: fillCanaryAttrs(
                    COMPARISON_CELL_NODE,
                    schema.nodes[COMPARISON_CELL_NODE]?.spec.attrs,
                  ),
                  content: [
                    {
                      type: "paragraph",
                      content: [{ type: "text", text: `WalledCellText-${CANARY}` }],
                    },
                    {
                      type: "blockquote",
                      content: [
                        {
                          type: "paragraph",
                          content: [{ type: "text", text: `NestedWalledCell-${CANARY}` }],
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
        // Cross-referenced ComparisonTable: only open row, but its cell cites crossRefOpenCite (`verdictDocuments: [secretCanaryDoc.id]`) -> table title/instruction/questions must be stripped!
        {
          type: COMPARISON_TABLE_NODE,
          attrs: {
            title: `CrossTableTitle-${CANARY}`,
            instruction: `CrossTableInstr-${CANARY}`,
            questions: [{ id: "cq-1", text: `CrossTableQ-${CANARY}` }],
          },
          content: [
            {
              type: COMPARISON_ROW_NODE,
              attrs: { documentId: openDoc.id, documentName: `CrossRowSpoof-${CANARY}` },
              content: [
                {
                  type: COMPARISON_CELL_NODE,
                  attrs: {
                    questionId: `cq-${CANARY}`,
                    status: "done",
                    message: `CrossCellMsg-${CANARY}`,
                    fillId: `cross-fill-${CANARY}`,
                  },
                  content: [
                    {
                      type: "paragraph",
                      content: [{ type: CITATION_NODE, attrs: crossRefOpenCite }],
                    },
                  ],
                },
              ],
            },
          ],
        },
        // Open ComparisonTable positive control: open row with spoofed row name, cell message, and
        // dangling spoofed questionId carrying CANARY -> CANARY stripped, while User title /
        // instruction / questions, live "Open Report", valid questionId, edited flag, and cell prose survive.
        {
          type: COMPARISON_TABLE_NODE,
          attrs: {
            title: "Open Comparison Title",
            instruction: "Open instruction",
            questions: [{ id: "oq-1", text: "Open Q", label: "Open Col", width: 220 }],
            providerId: `prov-${CANARY}`,
            modelId: `model-${CANARY}`,
          },
          content: [
            {
              type: COMPARISON_ROW_NODE,
              attrs: { documentId: openDoc.id, documentName: `OpenRowSpoof-${CANARY}` },
              content: [
                {
                  type: COMPARISON_CELL_NODE,
                  attrs: {
                    questionId: "oq-1",
                    status: "done",
                    edited: true,
                    message: `OpenCellMsg-${CANARY}`,
                    fillId: `open-fill-${CANARY}`,
                    resetsAt: `open-reset-${CANARY}`,
                  },
                  content: [
                    { type: "paragraph", content: [{ type: "text", text: "Open cell answer" }] },
                  ],
                },
                {
                  type: COMPARISON_CELL_NODE,
                  attrs: {
                    questionId: `oq-spoof-${CANARY}`,
                    status: "done",
                  },
                  content: [{ type: "paragraph", content: [{ type: "text", text: "Extra cell" }] }],
                },
              ],
            },
          ],
        },
        // Unknown leaf and container custom nodes carrying CANARY -> must be dropped completely.
        {
          type: "unknownCanaryLeaf",
          attrs: { payload: `LeafPayload-${CANARY}` },
        },
        {
          type: "unknownCanaryContainer",
          attrs: { payload: `ContainerPayload-${CANARY}` },
          content: [
            { type: "paragraph", content: [{ type: "text", text: `UnknownContainer-${CANARY}` }] },
          ],
        },
        ...perMarkParagraphs,
      ],
    };

    // Guardrail: fail if ANY node type in the Note schema is missing from the canary document.
    expect([...coveredNodes].sort()).toEqual(Object.keys(schema.nodes).sort());
    expect(allMarkNames.length).toBeGreaterThan(0);

    const editor = mountEditor({
      content,
      runs: [canaryRun.run],
      folderId: null,
      extraExtensions: [UnknownCanaryLeaf, UnknownCanaryContainer],
    });
    const fullSlice = editor.state.doc.slice(0, editor.state.doc.content.size);

    const hostDoc = editor.view.dom.ownerDocument;
    const ViewEvent = hostDoc.defaultView?.Event ?? Event;
    const dispatchCopy = () => {
      const bag: Record<string, string> = {};
      const event = new ViewEvent("copy", { bubbles: true, cancelable: true }) as ClipboardEvent;
      Object.defineProperty(event, "clipboardData", {
        value: {
          clearData: () => {
            for (const key of Object.keys(bag)) delete bag[key];
          },
          getData: (type: string) => bag[type] ?? "",
          setData: (type: string, value: string) => {
            bag[type] = value;
          },
          files: [],
          items: [],
          types: Object.keys(bag),
        },
      });
      editor.view.dom.dispatchEvent(event);
      return bag;
    };
    const dispatchDrag = () => {
      const origPosAtCoords = editor.view.posAtCoords.bind(editor.view);
      editor.view.posAtCoords = () => ({ pos: 1, inside: 0 });
      const dragged: Record<string, string> = {};
      const dragEvent = new ViewEvent("dragstart", {
        bubbles: true,
        cancelable: true,
      }) as DragEvent;
      Object.defineProperty(dragEvent, "clientX", { value: 1 });
      Object.defineProperty(dragEvent, "clientY", { value: 1 });
      Object.defineProperty(dragEvent, "dataTransfer", {
        value: {
          files: [],
          items: [],
          types: [],
          clearData: () => {},
          setData: (type: string, value: string) => {
            dragged[type] = value;
          },
          setDragImage: () => {},
        },
      });
      try {
        editor.view.dom.dispatchEvent(dragEvent);
      } finally {
        editor.view.posAtCoords = origPosAtCoords;
      }
      return dragged;
    };

    // 1. Whole-document copy (`serializeForClipboard` + real `copy` event) and drag (`dragstart`).
    const copied = editor.view.serializeForClipboard(fullSlice);
    expect(copied.dom.innerHTML).not.toContain(CANARY);
    expect(copied.text).not.toContain(CANARY);
    expect(JSON.stringify(copied.slice.toJSON())).not.toContain(CANARY);
    expect(copied.dom.innerHTML).not.toContain("UnknownLeaf");
    expect(copied.dom.innerHTML).not.toContain("UnknownContainer");
    expect(copied.text).not.toContain("UnknownLeaf");
    expect(copied.text).not.toContain("UnknownContainer");

    // Cross-referenced open Citation lost its check reason, verdict, quote, and badge verdict state,
    // while keeping verified live open Document identity ("Open Report, p. 2").
    const openCiteSpan = [
      ...copied.dom.querySelectorAll(`span[data-type="${CITATION_NODE}"]`),
    ].find((span) => span.getAttribute("data-document-id") === openDoc.id);
    expect(openCiteSpan).toBeTruthy();
    expect(openCiteSpan?.getAttribute("data-document-name")).toBe("Open Report");
    expect(openCiteSpan?.getAttribute("data-check")).toBe("checking");
    expect(openCiteSpan?.getAttribute("data-check-reason")).toBeNull();
    expect(openCiteSpan?.getAttribute("data-verdict")).toBeNull();
    expect(openCiteSpan?.getAttribute("data-verdict-documents")).toBeNull();
    expect(openCiteSpan?.getAttribute("data-quote")).toBeNull();
    // Free-text `sheet` was stripped from `rows` location, leaving verified open Document + numeric row.
    expect(copied.dom.innerHTML).toContain("Open Report, row 2");
    expect(copied.text).toContain("Open Report, row 2");

    // Positive controls: plain User prose, plain User footnote, open ComparisonTable, open text figure, and numeric figure shown values survive.
    expect(copied.dom.innerHTML).toContain("User prose");
    expect(copied.dom.innerHTML).toContain("Plain user footnote");
    expect(copied.dom.innerHTML).toContain("Open Comparison Title");
    expect(copied.dom.innerHTML).toContain("Open cell answer");
    expect(copied.dom.innerHTML).toContain("OpenWorkbookText");
    expect(copied.dom.innerHTML).toContain("$1,828,400");
    expect(copied.dom.innerHTML).toContain("$200,000");
    expect(copied.dom.innerHTML).toContain("Kept inside Vault");
    expect(copied.dom.innerHTML).not.toContain("WalledWorkbookText");
    expect(copied.dom.innerHTML).not.toContain("MalformedFig");
    expect(copied.text).not.toContain("WalledWorkbookText");
    expect(copied.text).not.toContain("MalformedFig");

    // Open ComparisonTable keeps valid `questionId` and `edited` on its open cell, while dropping
    // spoofed `questionId` that does not match any question in `questions`.
    const openCompTable = [
      ...copied.dom.querySelectorAll(`table[data-type="${COMPARISON_TABLE_NODE}"]`),
    ].find((table) => table.getAttribute("data-title") === "Open Comparison Title");
    expect(openCompTable).toBeTruthy();
    const openCompCells = [
      ...(openCompTable?.querySelectorAll(`td[data-type="${COMPARISON_CELL_NODE}"]`) ?? []),
    ];
    expect(openCompCells[0]?.getAttribute("data-question-id")).toBe("oq-1");
    expect(openCompCells[0]?.getAttribute("data-edited")).toBe("true");
    expect(openCompCells[1]?.getAttribute("data-question-id")).toBeNull();

    editor.commands.selectAll();
    const wholeCopyBag = dispatchCopy();
    expect(wholeCopyBag["text/html"] ?? "").not.toContain(CANARY);
    expect(wholeCopyBag["text/plain"] ?? "").not.toContain(CANARY);

    const wholeDragged = dispatchDrag();
    expect(wholeDragged["text/html"]).toBeTruthy();
    expect(wholeDragged["text/html"] ?? "").not.toContain(CANARY);
    expect(wholeDragged["text/plain"] ?? "").not.toContain(CANARY);

    // 1b. Walled workbook text figure copied & pasted into another Note never becomes plain prose
    // and never reaches HTML or Markdown export (#4059).
    let wbTextFigPos = -1;
    let wbTextFigSize = 0;
    editor.state.doc.descendants((node, pos) => {
      if (
        node.type.name === CALCULATED_FIGURE_NODE &&
        node.attrs.id === `fig-wb-text-secret-${CANARY}` &&
        wbTextFigPos < 0
      ) {
        wbTextFigPos = pos;
        wbTextFigSize = node.nodeSize;
        return false;
      }
      return true;
    });
    expect(wbTextFigPos).toBeGreaterThan(0);
    editor.commands.setTextSelection({
      from: wbTextFigPos,
      to: wbTextFigPos + wbTextFigSize,
    });
    const wbTextCopyBag = dispatchCopy();
    expect(wbTextCopyBag["text/html"] ?? "").not.toContain(CANARY);
    expect(wbTextCopyBag["text/plain"] ?? "").not.toContain(CANARY);
    expect(wbTextCopyBag["text/plain"] ?? "").toContain("Kept inside Vault");
    const wbTextDragBag = dispatchDrag();
    expect(wbTextDragBag["text/html"] ?? "").not.toContain(CANARY);
    expect(wbTextDragBag["text/plain"] ?? "").not.toContain(CANARY);
    expect(wbTextDragBag["text/plain"] ?? "").toContain("Kept inside Vault");

    const dispatchPaste = (target: Editor, bag: Record<string, string>) => {
      const event = new ViewEvent("paste", { bubbles: true, cancelable: true }) as ClipboardEvent;
      Object.defineProperty(event, "clipboardData", {
        value: {
          getData: (type: string) => bag[type] ?? "",
          files: [],
          items: [],
          types: Object.keys(bag),
        },
      });
      target.view.dom.dispatchEvent(event);
    };

    const otherNote = new Editor({
      element: hostDoc.createElement("div") as unknown as HTMLElement,
      enableCoreExtensions: { clipboardTextSerializer: false },
      editorProps: { handleScrollToSelection: () => true },
      extensions: [
        ...noteExtensions({ underWall: () => true }),
        CopyCitations.configure({
          figureRuns: () => [],
          folderId: () => null,
          mindId: () => "mind-other-note",
        }),
      ],
      content: { type: "doc", content: [{ type: "paragraph" }] },
    });
    onTestFinished(() => otherNote.destroy());
    otherNote.commands.setTextSelection(1);
    dispatchPaste(otherNote, wbTextCopyBag);
    const pastedWbExport = exportEditorDoc(otherNote.state.doc);
    expect(pastedWbExport.markdown).not.toContain(CANARY);
    expect(pastedWbExport.html).not.toContain(CANARY);
    expect(pastedWbExport.markdown).toContain("Kept inside Vault");
    expect(pastedWbExport.html).toContain("Kept inside Vault");

    // 1c. Open ComparisonTable copied under a wall and pasted into another Note preserves
    // `title`/`instruction`/`questions`/`questionId` so edited open cells reach Markdown (#4059).
    let openTablePos = -1;
    let openTableSize = 0;
    editor.state.doc.descendants((node, pos) => {
      if (
        node.type.name === COMPARISON_TABLE_NODE &&
        node.attrs.title === "Open Comparison Title" &&
        openTablePos < 0
      ) {
        openTablePos = pos;
        openTableSize = node.nodeSize;
        return false;
      }
      return true;
    });
    expect(openTablePos).toBeGreaterThan(0);
    editor.view.dispatch(
      editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, openTablePos)),
    );
    const openCompBag = dispatchCopy();
    expect(openCompBag["text/html"] ?? "").not.toContain(CANARY);
    expect(openCompBag["text/plain"] ?? "").not.toContain(CANARY);
    const openCompDest = new Editor({
      element: hostDoc.createElement("div") as unknown as HTMLElement,
      enableCoreExtensions: { clipboardTextSerializer: false },
      editorProps: { handleScrollToSelection: () => true },
      extensions: [
        ...noteExtensions({ underWall: () => true }),
        CopyCitations.configure({
          figureRuns: () => [],
          folderId: () => null,
          mindId: () => "mind-open-comp-dest",
        }),
      ],
      content: { type: "doc", content: [{ type: "paragraph" }] },
    });
    onTestFinished(() => openCompDest.destroy());
    openCompDest.commands.setTextSelection(1);
    dispatchPaste(openCompDest, openCompBag);
    const openCompExport = exportEditorDoc(openCompDest.state.doc);
    expect(openCompExport.markdown).toContain("Open Col");
    expect(openCompExport.markdown).toContain("Open Report");
    expect(openCompExport.markdown).toContain("Open cell answer");
    expect(openCompExport.markdown).not.toContain(CANARY);
    expect(openTableSize).toBeGreaterThan(0);

    // 2. Partial selections inside blocked/walled containers AND from open prose into a footnote
    // whose walled Citation lies just past the selection's end (or before its start) (#4059).
    const findTextRange = (needle: string): { from: number; to: number } | null => {
      let range: { from: number; to: number } | null = null;
      editor.state.doc.descendants((node, pos) => {
        if (node.isText && node.text?.includes(needle) && range === null) {
          const offset = node.text.indexOf(needle);
          range = { from: pos + offset, to: pos + offset + needle.length };
          return false;
        }
        return true;
      });
      return range;
    };

    const openLeadRange = findTextRange("Open lead ");
    const footLeadRange = findTextRange(`FootLead-${CANARY}`);
    const footTailRange = findTextRange(`FootTail-${CANARY}`);
    const openTrailRange = findTextRange(" open trail ");
    const openFootLeadRange = findTextRange("OpenFootLead");
    expect(openLeadRange).not.toBeNull();
    expect(footLeadRange).not.toBeNull();
    expect(footTailRange).not.toBeNull();
    expect(openTrailRange).not.toBeNull();
    expect(openFootLeadRange).not.toBeNull();
    if (openLeadRange && footLeadRange && footTailRange && openTrailRange && openFootLeadRange) {
      // Forward cross-boundary selection: open prose -> inside footnote BEFORE its walled Citation.
      const crossIntoFoot = { from: openLeadRange.from + 5, to: footLeadRange.to };
      // Also check `doc.slice` BEFORE updating selection (verifies ID-based lookup in `sourceDoc`).
      const docSliceOnly = editor.view.serializeForClipboard(
        editor.state.doc.slice(crossIntoFoot.from, crossIntoFoot.to),
      );
      expect(docSliceOnly.dom.innerHTML).not.toContain(CANARY);
      expect(docSliceOnly.text).not.toContain(CANARY);
      expect(docSliceOnly.dom.innerHTML).toContain("lead");
      expect(docSliceOnly.dom.innerHTML).toContain("Kept inside Vault");

      editor.commands.setTextSelection(crossIntoFoot);
      const selCrossInto = editor.view.serializeForClipboard(editor.state.selection.content());
      expect(selCrossInto.dom.innerHTML).not.toContain(CANARY);
      expect(selCrossInto.text).not.toContain(CANARY);
      expect(JSON.stringify(selCrossInto.slice.toJSON())).not.toContain(CANARY);
      expect(selCrossInto.text).toContain("lead");
      expect(selCrossInto.text).toContain("Kept inside Vault");
      const crossCopyBag = dispatchCopy();
      expect(crossCopyBag["text/html"] ?? "").not.toContain(CANARY);
      expect(crossCopyBag["text/plain"] ?? "").not.toContain(CANARY);
      const crossDragBag = dispatchDrag();
      expect(crossDragBag["text/html"] ?? "").not.toContain(CANARY);
      expect(crossDragBag["text/plain"] ?? "").not.toContain(CANARY);

      // Reverse cross-boundary selection: inside footnote AFTER its walled Citation -> open prose.
      const crossOutOfFoot = { from: footTailRange.from, to: openTrailRange.to - 1 };
      editor.commands.setTextSelection(crossOutOfFoot);
      const selCrossOut = editor.view.serializeForClipboard(editor.state.selection.content());
      expect(selCrossOut.dom.innerHTML).not.toContain(CANARY);
      expect(selCrossOut.text).not.toContain(CANARY);
      expect(JSON.stringify(selCrossOut.slice.toJSON())).not.toContain(CANARY);
      expect(selCrossOut.text).toContain("open trail");
      const crossOutCopyBag = dispatchCopy();
      expect(crossOutCopyBag["text/html"] ?? "").not.toContain(CANARY);
      expect(crossOutCopyBag["text/plain"] ?? "").not.toContain(CANARY);
      const crossOutDragBag = dispatchDrag();
      expect(crossOutDragBag["text/html"] ?? "").not.toContain(CANARY);
      expect(crossOutDragBag["text/plain"] ?? "").not.toContain(CANARY);

      // Positive control: open prose -> inside OPEN footnote keeps open footnote words.
      editor.commands.setTextSelection({
        from: openTrailRange.from + 1,
        to: openFootLeadRange.to,
      });
      const openFootCross = editor.view.serializeForClipboard(editor.state.selection.content());
      expect(openFootCross.dom.innerHTML).toContain("open trail");
      expect(openFootCross.dom.innerHTML).toContain("OpenFootLead");
    }

    for (const needle of [
      `AnalysisCell-${CANARY}`,
      `WalledCellText-${CANARY}`,
      `NestedWalledCell-${CANARY}`,
      `UnknownContainer-${CANARY}`,
    ]) {
      const range = findTextRange(needle);
      expect(range).not.toBeNull();
      if (!range) continue;

      // Active TextSelection copy event + dragstart + serializeForClipboard(selection.content() & doc.slice)
      editor.commands.setTextSelection(range);
      const docPartial = editor.view.serializeForClipboard(
        editor.state.doc.slice(range.from, range.to),
      );
      expect(docPartial.dom.innerHTML).not.toContain(CANARY);
      expect(docPartial.text).not.toContain(CANARY);
      expect(JSON.stringify(docPartial.slice.toJSON())).not.toContain(CANARY);

      const selPartial = editor.view.serializeForClipboard(editor.state.selection.content());
      expect(selPartial.dom.innerHTML).not.toContain(CANARY);
      expect(selPartial.text).not.toContain(CANARY);
      expect(JSON.stringify(selPartial.slice.toJSON())).not.toContain(CANARY);

      const copyBag = dispatchCopy();
      expect(copyBag["text/html"] ?? "").not.toContain(CANARY);
      expect(copyBag["text/plain"] ?? "").not.toContain(CANARY);

      const dragBag = dispatchDrag();
      expect(dragBag["text/html"] ?? "").not.toContain(CANARY);
      expect(dragBag["text/plain"] ?? "").not.toContain(CANARY);
    }

    // 3. Lone dropped nodes (`wordAtom`, `unknownCanaryLeaf`): empty sanitized slice never leaks raw doc text.
    for (const targetType of ["wordAtom", "unknownCanaryLeaf"]) {
      let nodePos = -1;
      let nodeSize = 0;
      editor.state.doc.descendants((node, pos) => {
        if (node.type.name === targetType && nodePos < 0) {
          nodePos = pos;
          nodeSize = node.nodeSize;
          return false;
        }
        return true;
      });
      expect(nodePos).toBeGreaterThan(0);
      editor.view.dispatch(
        editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, nodePos)),
      );
      const atomCopy = editor.view.serializeForClipboard(
        editor.state.doc.slice(nodePos, nodePos + nodeSize),
      );
      expect(atomCopy.dom.innerHTML).not.toContain(CANARY);
      expect(atomCopy.text).toBe("");
    }
  });

  // protects=closing a Note clears its last-copy record, restoring a copy requires our in-memory random HTML mark (not identical visible bytes alone), repeated pastes into the same open Note work, and every pasted Citation under a wall gets a fresh id whether or not the original still exists (#4059, R2 & R3); fails_when=closing the Note leaves restore active, byte-equal external HTML without our random mark restores, or a cut/deleted Citation keeps its old id on paste under a wall.
  test("clears last-copy on Note close, requires random HTML mark for restore, and assigns fresh Citation ids under a wall (R2 & R3)", () => {
    storeState.documents = [secretDoc, openDoc];
    storeState.settings = { language: "en" };
    storeState.library = {
      groups: [{ id: "wall-1", name: "Vault", parentId: null, keepInside: true }],
      documentWalls: { [secretDoc.id]: { wallId: "wall-1", byUser: true } },
    };

    const editor = mountEditor({
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              { type: "text", text: "Val " },
              {
                type: CALCULATED_FIGURE_NODE,
                attrs: {
                  id: "fig-nonce-1",
                  figure: formulaFigure(secretCitation, "$914,200", 914200, "$1,828,400"),
                  analysisId: null,
                },
              },
              { type: "text", text: " " },
              {
                type: CITATION_NODE,
                attrs: { ...openCitation, id: "open-cite-orig-id" },
              },
              {
                type: CITATION_NODE,
                attrs: { ...secretCitation, id: "secret-cite-orig-id" },
              },
            ],
          },
          { type: "paragraph", content: [{ type: "text", text: "End: " }] },
        ],
      },
      folderId: null,
      mindId: "mind-r2-r3",
    });

    const hostDoc = editor.view.dom.ownerDocument;
    const ViewEvent = hostDoc.defaultView?.Event ?? Event;
    const makeClipboard = (initial: Record<string, string> = {}) => {
      const bag: Record<string, string> = { ...initial };
      return {
        bag,
        data: {
          clearData: () => {
            for (const key of Object.keys(bag)) delete bag[key];
          },
          getData: (type: string) => bag[type] ?? "",
          setData: (type: string, value: string) => {
            bag[type] = value;
          },
          files: [],
          items: [],
          types: Object.keys(bag),
        },
      };
    };
    const fire = (
      target: Editor,
      type: "copy" | "cut" | "paste",
      clipboardData: ReturnType<typeof makeClipboard>["data"],
    ) => {
      const event = new ViewEvent(type, { bubbles: true, cancelable: true }) as ClipboardEvent;
      Object.defineProperty(event, "clipboardData", { value: clipboardData });
      target.view.dom.dispatchEvent(event);
    };
    const countFigures = (target: Editor) => {
      let n = 0;
      target.state.doc.descendants((node) => {
        if (node.type.name === CALCULATED_FIGURE_NODE) n += 1;
        return true;
      });
      return n;
    };
    const citationIdsIn = (target: Editor) => {
      const ids: unknown[] = [];
      target.state.doc.descendants((node) => {
        if (node.type.name === CITATION_NODE) ids.push(node.attrs.id ?? null);
        return true;
      });
      return ids;
    };

    // 1. Copy first paragraph (figure + open Citation + secret Citation).
    const firstEnd = editor.state.doc.child(0).nodeSize - 1;
    editor.commands.setTextSelection({ from: 1, to: firstEnd });
    const clip = makeClipboard();
    fire(editor, "copy", clip.data);
    const html = clip.bag["text/html"] ?? "";
    const plain = clip.bag["text/plain"] ?? "";
    // Clipboard carries a random copy mark and NEVER carries the original figure or Citation ids.
    expect(html).toContain(`${INTERNAL_COPY_MARK_ATTRIBUTE}=`);
    expect(html).not.toContain("data-figure");
    expect(html).not.toContain("open-cite-orig-id");
    expect(html).not.toContain("secret-cite-orig-id");

    // 2. Forged/external clipboard with identical visible bytes EXCEPT without our random mark -> NO restore!
    const strippedHtml = html.replace(
      new RegExp(`<span[^>]*${INTERNAL_COPY_MARK_ATTRIBUTE}=[^>]*><\\/span>`, "gi"),
      "",
    );
    expect(strippedHtml).not.toContain(`${INTERNAL_COPY_MARK_ATTRIBUTE}=`);
    const forgedClip = makeClipboard({ "text/html": strippedHtml, "text/plain": plain });
    const endParaStart = editor.state.doc.child(0).nodeSize + 1;
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    fire(editor, "paste", forgedClip.data);
    expect(countFigures(editor)).toBe(1);
    // Remove the forged paste from paragraph 2 so step 3's cut removes every Citation from `doc`.
    editor.commands.deleteRange({ from: endParaStart, to: editor.state.doc.content.size - 1 });
    editor.commands.insertContentAt(endParaStart, "End: ");
    expect(citationIdsIn(editor)).toEqual(["open-cite-orig-id", "secret-cite-orig-id"]);

    // 3. Re-copy and paste TWICE into the same open Note -> both pastes restore the figure, and even after deleting the original Citations (cut + paste), every pasted Citation gets a fresh id under a wall (R3)!
    editor.commands.setTextSelection({ from: 1, to: firstEnd });
    const cutClip = makeClipboard();
    fire(editor, "cut", cutClip.data);
    expect(countFigures(editor)).toBe(0);
    expect(citationIdsIn(editor)).toHaveLength(0);

    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    fire(editor, "paste", cutClip.data);
    expect(countFigures(editor)).toBe(1);
    const idsAfterFirstPaste = citationIdsIn(editor);
    expect(idsAfterFirstPaste).toHaveLength(2);
    expect(idsAfterFirstPaste).not.toContain("open-cite-orig-id");
    expect(idsAfterFirstPaste).not.toContain("secret-cite-orig-id");
    expect(idsAfterFirstPaste.every((id) => typeof id === "string" && id.length > 0)).toBe(true);

    // Second paste of the same copy into the same open Note also works while the Note stays open.
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    fire(editor, "paste", cutClip.data);
    expect(countFigures(editor)).toBe(2);
    const idsAfterSecondPaste = citationIdsIn(editor);
    expect(idsAfterSecondPaste).toHaveLength(4);
    expect(new Set(idsAfterSecondPaste).size).toBe(4);

    // 4. Close the Note (`destroy()`) -> clears last-copy record so reopening the same `mindId` does NOT restore!
    editor.destroy();
    const reopened = new Editor({
      element: hostDoc.createElement("div") as unknown as HTMLElement,
      editorProps: { handleScrollToSelection: () => true },
      extensions: [
        ...noteExtensions({ underWall: () => true }),
        CopyCitations.configure({
          figureRuns: () => [],
          folderId: () => null,
          mindId: () => "mind-r2-r3",
        }),
      ],
      content: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: "Reopened: " }] }],
      },
    });
    onTestFinished(() => reopened.destroy());
    reopened.commands.setTextSelection(reopened.state.doc.content.size - 1);
    fire(reopened, "paste", cutClip.data);
    expect(countFigures(reopened)).toBe(0);
    expect(JSON.stringify(reopened.getJSON())).not.toContain(INTERNAL_COPY_MARK_ATTRIBUTE);

    // 5. Direct Citation schema check (`citationSchema.ts:41`): with `underWall: () => true` and NO CopyCitations,
    // cutting a Citation (so the original is gone from `doc`) and pasting it still assigns a fresh id (R3).
    const directEditor = new Editor({
      element: hostDoc.createElement("div") as unknown as HTMLElement,
      editorProps: { handleScrollToSelection: () => true },
      extensions: [...noteExtensions({ underWall: () => true })],
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              { type: CITATION_NODE, attrs: { ...openCitation, id: "direct-cite-orig-id" } },
            ],
          },
          { type: "paragraph", content: [{ type: "text", text: "Target: " }] },
        ],
      },
    });
    onTestFinished(() => directEditor.destroy());
    const directClip = makeClipboard();
    directEditor.commands.setTextSelection({
      from: 1,
      to: directEditor.state.doc.child(0).nodeSize - 1,
    });
    fire(directEditor, "cut", directClip.data);
    expect(citationIdsIn(directEditor)).toHaveLength(0);
    expect(directClip.bag["text/html"]).toContain('data-citation-id="direct-cite-orig-id"');
    directEditor.commands.setTextSelection(directEditor.state.doc.content.size - 1);
    fire(directEditor, "paste", directClip.data);
    const directIds = citationIdsIn(directEditor);
    expect(directIds).toHaveLength(1);
    expect(directIds[0]).not.toBe("direct-cite-orig-id");
    expect(typeof directIds[0]).toBe("string");
  });

  // protects=with no wall active OR under an unrelated wall, CopyCitations plain-text and open Comparison table copy output matches `main` exactly across partial selections of lists (including empty leading items and selectAll), tables (partial cell, cross-cell, CellSelection), code blocks (including leading/trailing newlines), CJK text, and edited open Comparison cells pasted into another Note (#4059); fails_when=no-wall or unrelated-wall copy drops leading/trailing newlines, drops questionId on open Comparison cells, or diverges from `main`'s clipboard serialization.
  test("no-wall and unrelated-wall open copy match main exactly for partial selections of lists, tables, code, CJK, and open Comparison tables", () => {
    storeState.documents = [openDoc, secretDoc];
    storeState.settings = { language: "en" };

    const content: JSONContent = {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "Intro" }] },
        {
          type: "bulletList",
          content: [
            {
              type: "listItem",
              content: [{ type: "paragraph", content: [{ type: "text", text: "First item" }] }],
            },
            {
              type: "listItem",
              content: [{ type: "paragraph", content: [{ type: "text", text: "Second item" }] }],
            },
            {
              type: "listItem",
              content: [{ type: "paragraph", content: [{ type: "text", text: "Third item" }] }],
            },
          ],
        },
        {
          type: "orderedList",
          content: [
            { type: "listItem", content: [{ type: "paragraph" }] },
            {
              type: "listItem",
              content: [{ type: "paragraph", content: [{ type: "text", text: "After empty" }] }],
            },
          ],
        },
        {
          type: "table",
          content: [
            {
              type: "tableRow",
              content: [
                {
                  type: "tableHeader",
                  content: [{ type: "paragraph", content: [{ type: "text", text: "Col A" }] }],
                },
                {
                  type: "tableHeader",
                  content: [{ type: "paragraph", content: [{ type: "text", text: "Col B" }] }],
                },
              ],
            },
            {
              type: "tableRow",
              content: [
                {
                  type: "tableCell",
                  content: [{ type: "paragraph", content: [{ type: "text", text: "Val 1" }] }],
                },
                {
                  type: "tableCell",
                  content: [{ type: "paragraph", content: [{ type: "text", text: "Val 2" }] }],
                },
              ],
            },
          ],
        },
        {
          type: "codeBlock",
          attrs: { language: "typescript" },
          content: [{ type: "text", text: "const a = 1;\nconst b = 2;\n" }],
        },
        { type: "paragraph", content: [{ type: "text", text: "第一段中文内容" }] },
        { type: "paragraph", content: [{ type: "text", text: "第二段中文内容" }] },
        {
          type: COMPARISON_TABLE_NODE,
          attrs: {
            title: "Open Filings",
            instruction: "Summarize key margin",
            questions: [
              { id: "q-margin", text: "What was gross margin?", label: "Margin", width: 220 },
            ],
          },
          content: [
            {
              type: COMPARISON_ROW_NODE,
              attrs: { documentId: openDoc.id, documentName: openDoc.name },
              content: [
                {
                  type: COMPARISON_CELL_NODE,
                  attrs: { questionId: "q-margin", status: "done", edited: true },
                  content: [
                    {
                      type: "paragraph",
                      content: [{ type: "text", text: "Edited open margin 18%" }],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };

    const ours = mountEditor({ content, mindId: "mind-parity-source" });
    const hostDoc = ours.view.dom.ownerDocument;
    // Reference editor matching `origin/main` before #4059: Tiptap's default ClipboardTextSerializer
    // enabled + `main`'s original `copiedText(slice.content, schema, sourceContext())` plugin.
    const MainCopyText = Extension.create({
      name: "mainCopyText",
      priority: 10002,
      addProseMirrorPlugins() {
        return [
          new Plugin({
            props: {
              clipboardTextSerializer: (slice, view) =>
                copiedText(slice.content, view.state.schema, sourceContext()),
            },
          }),
        ];
      },
    });
    const baseline = new Editor({
      element: hostDoc.createElement("div") as unknown as HTMLElement,
      editorProps: { handleScrollToSelection: () => true },
      extensions: [...noteExtensions(), MainCopyText],
      content,
    });
    onTestFinished(() => baseline.destroy());

    const textPos = (editor: Editor, needle: string) => {
      let found = -1;
      editor.state.doc.descendants((node, pos) => {
        if (node.isText && node.text?.includes(needle) && found < 0) {
          found = pos + node.text.indexOf(needle);
          return false;
        }
        return true;
      });
      return found;
    };

    let emptyListParaPos = -1;
    let cell1Pos = -1;
    let cell2Pos = -1;
    let compTablePos = -1;
    ours.state.doc.descendants((node, pos) => {
      if (node.type.name === "orderedList" && emptyListParaPos < 0) emptyListParaPos = pos + 3;
      if (node.type.name === "tableCell") {
        if (cell1Pos < 0) cell1Pos = pos;
        else if (cell2Pos < 0) cell2Pos = pos;
      }
      if (node.type.name === COMPARISON_TABLE_NODE && compTablePos < 0) compTablePos = pos;
      return true;
    });
    expect(emptyListParaPos).toBeGreaterThan(0);
    expect(cell1Pos).toBeGreaterThan(0);
    expect(cell2Pos).toBeGreaterThan(cell1Pos);
    expect(compTablePos).toBeGreaterThan(0);

    const ranges: [string, number, number][] = [
      ["list mid1..mid2", textPos(ours, "item"), textPos(ours, "Second") + 6],
      ["list start1..mid2", textPos(ours, "First"), textPos(ours, "Second") + 6],
      ["list mid2..end2", textPos(ours, "Second") + 3, textPos(ours, "Second") + 11],
      ["list empty..after", emptyListParaPos, textPos(ours, "After empty") + 5],
      ["intro..list mid1", textPos(ours, "Intro") + 2, textPos(ours, "First") + 5],
      ["table partial cell", textPos(ours, "Val 1") + 1, textPos(ours, "Val 1") + 5],
      ["table cross cells", textPos(ours, "Val 1") + 2, textPos(ours, "Val 2") + 3],
      ["code mid-line", textPos(ours, "const a") + 6, textPos(ours, "const b") + 9],
      ["code leading newline", textPos(ours, "\nconst b"), textPos(ours, "const b") + 9],
      ["code trailing newline", textPos(ours, "const b"), textPos(ours, "const b = 2;\n") + 13],
      ["cjk single paragraph", textPos(ours, "中文"), textPos(ours, "中文") + 4],
      ["cjk across paragraphs", textPos(ours, "中文"), textPos(ours, "第二段") + 4],
    ];

    const ViewEvent = hostDoc.defaultView?.Event ?? Event;
    const copyPasteMarkdown = (mode: string) => {
      ours.view.dispatch(
        ours.state.tr.setSelection(NodeSelection.create(ours.state.doc, compTablePos)),
      );
      const bag: Record<string, string> = {};
      const copyEvent = new ViewEvent("copy", {
        bubbles: true,
        cancelable: true,
      }) as ClipboardEvent;
      Object.defineProperty(copyEvent, "clipboardData", {
        value: {
          clearData: () => {
            for (const key of Object.keys(bag)) delete bag[key];
          },
          getData: (type: string) => bag[type] ?? "",
          setData: (type: string, value: string) => {
            bag[type] = value;
          },
          files: [],
          items: [],
          types: Object.keys(bag),
        },
      });
      ours.view.dom.dispatchEvent(copyEvent);

      const dest = new Editor({
        element: hostDoc.createElement("div") as unknown as HTMLElement,
        enableCoreExtensions: { clipboardTextSerializer: false },
        editorProps: { handleScrollToSelection: () => true },
        extensions: [
          ...noteExtensions(),
          CopyCitations.configure({
            figureRuns: () => [],
            folderId: () => null,
            mindId: () => `mind-parity-dest-${mode}`,
          }),
        ],
        content: { type: "doc", content: [{ type: "paragraph" }] },
      });
      onTestFinished(() => dest.destroy());
      dest.commands.setTextSelection(1);
      const pasteEvent = new ViewEvent("paste", {
        bubbles: true,
        cancelable: true,
      }) as ClipboardEvent;
      Object.defineProperty(pasteEvent, "clipboardData", {
        value: {
          getData: (type: string) => bag[type] ?? "",
          files: [],
          items: [],
          types: Object.keys(bag),
        },
      });
      dest.view.dom.dispatchEvent(pasteEvent);
      return exportEditorDoc(dest.state.doc).markdown;
    };

    const modes: [
      string,
      {
        groups: { id: string; name: string; parentId: string | null; keepInside: boolean }[];
        documentWalls: Record<string, { wallId: string; byUser: boolean }>;
      },
    ][] = [
      ["no-wall", { groups: [], documentWalls: {} }],
      [
        "unrelated-wall",
        {
          groups: [{ id: "wall-unrelated", name: "Vault", parentId: null, keepInside: true }],
          documentWalls: { [secretDoc.id]: { wallId: "wall-unrelated", byUser: true } },
        },
      ],
    ];

    const compMarkdownByMode: Record<string, string> = {};
    for (const [mode, library] of modes) {
      storeState.library = library;
      for (const [label, from, to] of ranges) {
        ours.commands.setTextSelection({ from, to });
        baseline.commands.setTextSelection({ from, to });
        const oursCopied = ours.view.serializeForClipboard(ours.state.selection.content());
        const mainCopied = baseline.view.serializeForClipboard(baseline.state.selection.content());
        expect(oursCopied.text, `${mode}: ${label}`).toBe(mainCopied.text);
      }

      // Explicit guardrails on the leading-newline cases (`\n\n\n\nAfter` and `\nconst b =`).
      ours.commands.setTextSelection({
        from: emptyListParaPos,
        to: textPos(ours, "After empty") + 5,
      });
      expect(ours.view.serializeForClipboard(ours.state.selection.content()).text, mode).toBe(
        "\n\n\n\nAfter",
      );
      ours.commands.setTextSelection({
        from: textPos(ours, "\nconst b"),
        to: textPos(ours, "const b") + 9,
      });
      expect(ours.view.serializeForClipboard(ours.state.selection.content()).text, mode).toBe(
        "\nconst b =",
      );

      // Table CellSelection parity.
      ours.view.dispatch(
        ours.state.tr.setSelection(CellSelection.create(ours.state.doc, cell1Pos, cell2Pos)),
      );
      baseline.view.dispatch(
        baseline.state.tr.setSelection(
          CellSelection.create(baseline.state.doc, cell1Pos, cell2Pos),
        ),
      );
      expect(ours.view.serializeForClipboard(ours.state.selection.content()).text, mode).toBe(
        baseline.view.serializeForClipboard(baseline.state.selection.content()).text,
      );

      // Whole-document selectAll parity (plain text AND normalized HTML structure/attributes).
      ours.commands.selectAll();
      baseline.commands.selectAll();
      const allOurs = ours.view.serializeForClipboard(ours.state.selection.content());
      const allBaseline = baseline.view.serializeForClipboard(baseline.state.selection.content());
      expect(allOurs.text, mode).toBe(allBaseline.text);
      const stripIds = (html: string) => html.replace(/\sdata-id="[^"]*"/g, "");
      expect(stripIds(allOurs.dom.innerHTML), `${mode}: html`).toBe(
        stripIds(allBaseline.dom.innerHTML),
      );

      compMarkdownByMode[mode] = copyPasteMarkdown(mode);
      expect(compMarkdownByMode[mode], mode).toContain("Margin");
      expect(compMarkdownByMode[mode], mode).toContain("Open Report");
      expect(compMarkdownByMode[mode], mode).toContain("Edited open margin 18%");
    }

    expect(compMarkdownByMode["unrelated-wall"]).toBe(compMarkdownByMode["no-wall"]);
  });
});
