import { type AnyExtension, Editor, getSchema, type JSONContent, Node } from "@tiptap/core";
import { NodeSelection } from "@tiptap/pm/state";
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
} from "../../src/renderer/src/editor/copyCitations";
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
    expect(html).toContain("Visible Widget Summary");
    expect(html).not.toContain("data-data");
    expect(html).not.toContain("data-payload");
    expect(html).not.toContain("Secret Ledger");
    expect(html).not.toContain(secretDoc.id);
    expect(html).not.toContain("SecretSheet");
    expect(html).not.toContain("Secret revenue was");
    expect(copied.text).not.toContain("Quarterly Debt Chart");
    expect(copied.text).toContain("Kept inside Vault");
    expect(copied.text).toContain("Visible Widget Summary");
    expect(copied.text).not.toContain("Secret Ledger");
    expect(copied.text).not.toContain("p. 1");

    // Drag path exercises the exact same allowlist sanitizer.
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
    expect(dragHtml).toContain("Visible Widget Summary");
    expect(dragHtml).not.toContain("data-data");
    expect(dragHtml).not.toContain("data-payload");
    expect(dragHtml).not.toContain("Secret Ledger");
    expect(dragHtml).not.toContain("SecretSheet");

    // Open Library positive control: an unwalled Chart keeps its title and structured data-data attribute,
    // while an unknown custom node is still flattened by default.
    storeState.library = { groups: [], documentWalls: {} };
    const openCopy = editor.view.serializeForClipboard(fullSlice);
    expect(openCopy.dom.innerHTML).toContain("Quarterly Debt Chart");
    expect(openCopy.dom.innerHTML).toContain("data-data");
    expect(openCopy.dom.innerHTML).not.toContain("data-payload");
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
    // Open ComparisonRow and its cell stay intact.
    expect(openRow?.getAttribute("data-document-id")).toBe(openDoc.id);
    expect(openRow?.getAttribute("data-document-name")).toBe("Open Report");
    const openCells = [
      ...(openRow?.querySelectorAll(`td[data-type="${COMPARISON_CELL_NODE}"]`) ?? []),
    ];
    expect(openCells[0]?.getAttribute("data-message")).toBe("Open Report omits Q3 debt.");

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
    expect(dragHtml).toContain("Open Report omits Q3 debt.");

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

    // Build blocks covering EVERY node type in schema.nodes with every attribute and walled/unproven text slot filled with CANARY.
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
            {
              type: record(DOCUMENT_CHIP_NODE),
              attrs: { documentId: secretCanaryDoc.id, name: `Chip-${CANARY}` },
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
                source: null,
                endnote: null,
              },
              content: [{ type: "text", text: "Plain user footnote" }],
            },
          ],
        },
        // Blocked Analysis table caption paragraph (text slot carries CANARY).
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
          content: [{ type: "paragraph", content: [{ type: "text", text: "User quote" }] }],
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
              content: [{ type: "paragraph", content: [{ type: "text", text: "Bullet item" }] }],
            },
          ],
        },
        {
          type: record("orderedList"),
          attrs: fillCanaryAttrs("orderedList", schema.nodes.orderedList?.spec.attrs),
          content: [
            {
              type: "listItem",
              content: [{ type: "paragraph", content: [{ type: "text", text: "Ordered item" }] }],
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
              content: [{ type: "paragraph", content: [{ type: "text", text: "Task item" }] }],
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
                  content: [{ type: "paragraph", content: [{ type: "text", text: "Header" }] }],
                },
                {
                  type: record("tableCell"),
                  attrs: fillCanaryAttrs("tableCell", schema.nodes.tableCell?.spec.attrs),
                  content: [{ type: "paragraph", content: [{ type: "text", text: "Plain cell" }] }],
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
          content: [{ type: "paragraph", content: [{ type: "text", text: "Answer body" }] }],
        },
        // Walled ComparisonTable (has a walled row -> title, instruction, questions, walled row & cell text/attrs all withheld).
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
                  ],
                },
              ],
            },
          ],
        },
        // Open ComparisonTable positive control (no walled rows while Library is loaded -> stays readable).
        {
          type: COMPARISON_TABLE_NODE,
          attrs: {
            title: "Open Comparison Title",
            instruction: "Open instruction",
            questions: [{ id: "oq-1", text: "Open Q" }],
          },
          content: [
            {
              type: COMPARISON_ROW_NODE,
              attrs: { documentId: openDoc.id, documentName: "Open Report" },
              content: [
                {
                  type: COMPARISON_CELL_NODE,
                  attrs: { questionId: "oq-1", status: "done" },
                  content: [
                    { type: "paragraph", content: [{ type: "text", text: "Open cell answer" }] },
                  ],
                },
              ],
            },
          ],
        },
        ...perMarkParagraphs,
      ],
    };

    // Guardrail: fail if ANY node type in the Note schema is missing from the canary document.
    expect([...coveredNodes].sort()).toEqual(Object.keys(schema.nodes).sort());
    expect(allMarkNames.length).toBeGreaterThan(0);

    const editor = mountEditor({ content, runs: [canaryRun.run], folderId: null });
    const fullSlice = editor.state.doc.slice(0, editor.state.doc.content.size);

    // 1. Copy path (`serializeForClipboard`)
    const copied = editor.view.serializeForClipboard(fullSlice);
    expect(copied.dom.innerHTML).not.toContain(CANARY);
    expect(copied.text).not.toContain(CANARY);
    expect(JSON.stringify(copied.slice.toJSON())).not.toContain(CANARY);

    // Positive controls: plain User prose, plain User footnote, open ComparisonTable, and walled figure shown value survive.
    expect(copied.dom.innerHTML).toContain("User prose");
    expect(copied.dom.innerHTML).toContain("Plain user footnote");
    expect(copied.dom.innerHTML).toContain("Open Comparison Title");
    expect(copied.dom.innerHTML).toContain("Open cell answer");
    expect(copied.dom.innerHTML).toContain("$1,828,400");
    expect(copied.dom.innerHTML).toContain("Kept inside Vault");

    // 2. Drag path (`dragstart` -> `dataTransfer`)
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
    expect(dragged["text/html"] ?? "").not.toContain(CANARY);
    expect(dragged["text/plain"] ?? "").not.toContain(CANARY);

    // 3. Lone dropped node (`wordAtom` alone): empty sanitized slice must not fall back to raw doc text.
    let atomPos = -1;
    let atomSize = 0;
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === "wordAtom" && atomPos < 0) {
        atomPos = pos;
        atomSize = node.nodeSize;
        return false;
      }
      return true;
    });
    expect(atomPos).toBeGreaterThan(0);
    editor.view.dispatch(
      editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, atomPos)),
    );
    const atomCopy = editor.view.serializeForClipboard(
      editor.state.doc.slice(atomPos, atomPos + atomSize),
    );
    expect(atomCopy.dom.innerHTML).not.toContain(CANARY);
    expect(atomCopy.text).toBe("");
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
});
