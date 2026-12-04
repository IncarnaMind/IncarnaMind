import { Editor, type JSONContent } from "@tiptap/core";
import { DOMParser } from "linkedom";
import { describe, expect, onTestFinished, test, vi } from "vitest";
import {
  ANALYSIS_TABLE_ATTRIBUTE,
  ANALYSIS_TABLE_NODE,
  CALCULATED_FIGURE_NODE,
  type CalculatedFigure,
  CITATION_NODE,
  FOOTNOTE_NODE,
  type RetainedFigureAnalysis,
} from "../../src/core/api";
import {
  COPY_INCOMPLETE_ATTRIBUTE,
  CopyCitations,
  FIGURE_RUNS_ATTRIBUTE,
} from "../../src/renderer/src/editor/copyCitations";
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
}: {
  content: JSONContent;
  runs?: RetainedFigureAnalysis[];
  folderId?: string | null;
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
    editorProps: { handleScrollToSelection: () => true },
    extensions: [
      ...noteExtensions(),
      CopyCitations.configure({
        figureRuns: () => runs,
        folderId: () => folderId,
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
  citation: typeof secretCitation,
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

function analysisFixture(citation: typeof secretCitation, runId: string, shown: string) {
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

    // Visible figure values stay in the text.
    expect(html).toContain("$1,828,400");
    expect(html).toContain("$914,200");
    expect(html).toContain("$200,000");
    expect(html).toContain("$100,000");
    // Zero walled source identity, sheet, quote, run id, or table binding survives.
    expect(html).not.toContain("Secret Ledger");
    expect(html).not.toContain(secretDoc.id);
    expect(html).not.toContain("SecretSheet");
    expect(html).not.toContain("Secret revenue was");
    expect(html).not.toContain("run-secret");
    expect(html).not.toContain("fig-formula-secret");
    expect(html).not.toContain("fig-workbook-secret");
    expect(html).not.toContain("fig-analysis-secret");
    expect(html).not.toContain("data-analysis-table");
    expect(html).not.toContain(COPY_INCOMPLETE_ATTRIBUTE);

    // Open figures and open analysis run stay intact.
    expect(html).toContain("fig-formula-open");
    expect(html).toContain("fig-analysis-open");
    expect(html).toContain(FIGURE_RUNS_ATTRIBUTE);
    expect(html).toContain("run-open");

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
    expect(draggedHtml).not.toContain("Secret Ledger");
    expect(draggedHtml).not.toContain(secretDoc.id);
    expect(draggedHtml).not.toContain("SecretSheet");
    expect(draggedHtml).not.toContain("run-secret");
    expect(draggedHtml).not.toContain("data-analysis-table");
    expect(draggedHtml).toContain("fig-formula-open");
    expect(draggedHtml).toContain("run-open");

    // Partial selection inside one cell of a blocked Analysis table must not leak the table's
    // `analysisTable` binding through ProseMirror's `data-pm-slice` ancestor context.
    let rowCellPos: number | null = null;
    editor.state.doc.descendants((node, pos) => {
      if (node.isText && node.text === "Row 1" && rowCellPos === null) {
        rowCellPos = pos;
        return false;
      }
      return true;
    });
    expect(rowCellPos).not.toBeNull();
    if (rowCellPos !== null) {
      const cellSlice = editor.state.doc.slice(rowCellPos, rowCellPos + 5);
      const cellCopy = editor.view.serializeForClipboard(cellSlice);
      expect(cellCopy.dom.innerHTML).toContain("Row 1");
      expect(cellCopy.dom.innerHTML).not.toContain("run-secret");
      expect(cellCopy.dom.innerHTML).not.toContain("analysisTable");
      expect(cellCopy.dom.innerHTML).not.toContain("summary");
      expect(cellCopy.dom.innerHTML).not.toContain("data-analysis-table");
    }

    // Missing Library state fails closed for ALL calculated figures (even open ones).
    storeState.library = null;
    const missingLibCopy = editor.view.serializeForClipboard(fullSlice);
    expect(missingLibCopy.dom.innerHTML).not.toContain("data-figure");
    expect(missingLibCopy.dom.innerHTML).not.toContain(FIGURE_RUNS_ATTRIBUTE);
    expect(missingLibCopy.dom.innerHTML).not.toContain("data-analysis-table");
    expect(missingLibCopy.dom.innerHTML).not.toContain("Open Report");

    // Open Library positive control: all calculated figures keep data-figure and runs.
    storeState.library = { groups: [], documentWalls: {} };
    const openCopy = editor.view.serializeForClipboard(fullSlice);
    expect(openCopy.dom.innerHTML).toContain("fig-formula-secret");
    expect(openCopy.dom.innerHTML).toContain("fig-workbook-secret");
    expect(openCopy.dom.innerHTML).toContain("fig-analysis-secret");
    expect(openCopy.dom.innerHTML).toContain("run-secret");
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
});
