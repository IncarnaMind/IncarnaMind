/**
 * Real `SheetView` DOM capture tests covering review findings on wide-sheet cited pages (#3963):
 * banner merges with frozen panes (B1), vertical merges on capture header rows (B2), drawing
 * overlays hidden during unsliced captures (B4), and row-gap slot trimming (Follow-up 2).
 */
import { DOMParser } from "linkedom";
import { act, type Context, createElement, type FunctionComponent } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { Document } from "../../src/core/api";
import type { PageArea } from "../../src/shared/citedPage";
import { xlsxPackage } from "../helpers/office";

const cell = (ref: string, value: string) =>
  `<c r="${ref}" t="inlineStr"><is><t>${value}</t></is></c>`;

const readCheckDoc = vi.hoisted(() => vi.fn(async () => null));
vi.mock("../../src/renderer/src/core", () => ({
  core: {
    on: () => () => undefined,
    readDocumentText: async () => ({ contentHash: "h1", pages: [] }),
    readCheckDoc,
    listApprovalRequests: async () => [],
    annotationCounts: async () => ({}),
    listAnnotations: async () => [],
  },
}));

let cleanup: (() => Promise<void>) | null = null;
afterEach(async () => {
  await cleanup?.();
  cleanup = null;
  vi.unstubAllGlobals();
});

async function renderCapture(
  bytes: Uint8Array,
  area: PageArea | null,
  quote: string,
): Promise<{ root: HTMLElement; citedCells: Element[] | null }> {
  const dom = new DOMParser().parseFromString("<html><body></body></html>", "text/html");
  const win = dom.defaultView;
  Object.defineProperty(dom, "fonts", { value: { load: async () => [] }, configurable: true });
  for (const [name, value] of Object.entries({
    clientWidth: 1000,
    offsetWidth: 1000,
    clientHeight: 600,
    offsetHeight: 600,
  }))
    Object.defineProperty(win.HTMLElement.prototype, name, { value, configurable: true });
  Object.defineProperty(win.HTMLElement.prototype, "scrollIntoView", {
    value: () => undefined,
    configurable: true,
  });
  class StubResizeObserver {
    observe() {}
    disconnect() {}
  }
  for (const [name, value] of Object.entries({
    document: dom,
    window: win,
    HTMLElement: win.HTMLElement,
    Element: win.Element,
    Node: win.Node,
    ResizeObserver: StubResizeObserver,
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    vi.stubGlobal(name, value);
  }
  const sheetPath = "../../src/renderer/src/viewer/SheetView.tsx";
  const filePath = "../../src/renderer/src/viewer/useDocumentFile.ts";
  const areaPath = "../../src/renderer/src/viewer/citedArea.ts";
  const { SheetView }: { SheetView: FunctionComponent<{ document: Document; target: unknown }> } =
    await import(sheetPath);
  const { VersionBytesContext }: { VersionBytesContext: Context<unknown> } = await import(filePath);
  const { CitedAreaContext }: { CitedAreaContext: Context<unknown> } = await import(areaPath);

  let areaGetter: (() => Element[] | null) | null = null;
  let failure: string | null = null;
  const doc = {
    id: "wb1",
    name: "Ledger.xlsx",
    kind: "xlsx",
    contentHash: "h1",
    status: "ready",
    readHiddenSheets: false,
  } as Document;
  const target = {
    documentId: doc.id,
    pageFrom: 1,
    pageTo: 1,
    quote,
    request: 1,
    citation: area ? { check: "found", number: 1, location: area } : undefined,
  };
  const container = dom.createElement("div", {});
  dom.body.append(container);
  const root = createRoot(container);
  cleanup = async () => {
    await act(() => root.unmount());
    container.remove();
  };
  readCheckDoc.mockClear();
  const view = createElement(SheetView, { document: doc, target });
  await act(async () => {
    root.render(
      createElement(
        VersionBytesContext.Provider,
        { value: { key: "h1", contentHash: "h1", bytes } },
        area
          ? createElement(
              CitedAreaContext.Provider,
              {
                value: {
                  area,
                  drawn: (getter: () => Element[] | null) => {
                    areaGetter = getter;
                  },
                  failed: (reason: string) => {
                    failure = reason;
                  },
                },
              },
              view,
            )
          : view,
      ),
    );
  });
  // The picture of a cited sheet holds none of its check's marks (#4972).
  if (area) expect(readCheckDoc).not.toHaveBeenCalled();
  for (let i = 0; i < 100 && !failure; i++) {
    if (area ? areaGetter !== null : container.querySelector("table") !== null) break;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
  }
  if (failure) throw new Error(`SheetView capture failed: ${failure}`);
  const getter = areaGetter as (() => Element[] | null) | null;
  if (area && !getter) {
    throw new Error(`SheetView did not become ready: ${container.innerHTML.slice(0, 400)}`);
  }
  return { root: container, citedCells: getter ? getter() : null };
}

describe("SheetView real DOM capture regressions (#3963)", () => {
  test("B1: banner merge A1:BZ1 with 1 frozen column does not flood thead with unfrozen columns", async () => {
    const bytes = xlsxPackage({
      sheets: [
        {
          name: "Ledger",
          xml:
            '<sheetViews><sheetView workbookViewId="0"><pane xSplit="1" ySplit="1" topLeftCell="B2" activePane="bottomRight" state="frozen"/></sheetView></sheetViews>' +
            "<sheetData>" +
            `<row r="1">${cell("A1", "Annual Maritime Ledger")}</row>` +
            `<row r="2">${cell("A2", "Kestrel")}${cell("B2", "10")}${cell("BZ2", "Ballast target")}</row>` +
            "</sheetData>" +
            '<mergeCells count="1"><mergeCell ref="A1:BZ1"/></mergeCells>',
        },
      ],
    });
    const { root } = await renderCapture(
      bytes,
      { kind: "rows", sheet: "Ledger", from: 2, to: 2, columns: { from: 77, to: 77 } },
      "Ballast target",
    );
    const headers = [...root.querySelectorAll("thead th")].map((th) => th.textContent);
    expect(headers[0]).toBe("A");
    expect(headers[1]).toBe("…");
    expect(headers[2]).toBe("BZ");
    expect(headers).not.toContain("B");
  });

  test("B2a: multi-row frozen vertical merge A1:A2 sets rowSpan=2 on header row 1 and aligns row 2", async () => {
    const bytes = xlsxPackage({
      sheets: [
        {
          name: "Ledger",
          xml:
            '<sheetViews><sheetView workbookViewId="0"><pane xSplit="1" ySplit="2" topLeftCell="B3" activePane="bottomRight" state="frozen"/></sheetView></sheetViews>' +
            "<sheetData>" +
            `<row r="1">${cell("A1", "Vessel")}${cell("BZ1", "Ballast")}</row>` +
            `<row r="2">${cell("BZ2", "Tonnes")}</row>` +
            `<row r="3">${cell("A3", "Kestrel")}${cell("BZ3", "940")}</row>` +
            "</sheetData>" +
            '<mergeCells count="1"><mergeCell ref="A1:A2"/></mergeCells>',
        },
      ],
    });
    const { root } = await renderCapture(
      bytes,
      { kind: "rows", sheet: "Ledger", from: 3, to: 3, columns: { from: 77, to: 77 } },
      "940",
    );
    const headerRows = [...root.querySelectorAll("tbody tr[data-capture-header]")];
    expect(headerRows).toHaveLength(2);
    const a1 = headerRows[0]?.querySelector('td[data-ref="A1"]');
    expect(a1?.getAttribute("rowspan") ?? a1?.getAttribute("rowSpan")).toBe("2");
    // Row 2 omits A2 (covered by A1's rowSpan=2), so it has 1 fewer child than row 1 and keeps BZ2 in col BZ.
    expect(headerRows[1]?.children.length).toBe((headerRows[0]?.children.length ?? 0) - 1);
    expect(headerRows[1]?.querySelector('td[data-ref="BZ2"]')?.textContent).toBe("Tonnes");
  });

  test("B2b: unfrozen detected headerRow > 1 with vertical merge starting above it keeps its cell aligned", async () => {
    const bytes = xlsxPackage({
      sheets: [
        {
          name: "Ledger",
          xml:
            "<sheetData>" +
            `<row r="1">${cell("A1", "Report title")}</row>` +
            `<row r="2">${cell("BZ2", "Ballast group")}</row>` +
            `<row r="3">${cell("A3", "Item")}${cell("C3", "North")}</row>` +
            `<row r="4">${cell("A4", "Kestrel")}<c r="C4"><v>100</v></c><c r="BZ4"><v>940</v></c></row>` +
            "</sheetData>" +
            '<mergeCells count="1"><mergeCell ref="BZ2:BZ3"/></mergeCells>',
        },
      ],
    });
    const { root } = await renderCapture(
      bytes,
      { kind: "rows", sheet: "Ledger", from: 4, to: 4, columns: { from: 77, to: 77 } },
      "940",
    );
    const headCount = root.querySelector("thead tr")?.children.length ?? 0;
    const headerRow = root.querySelector("tbody tr[data-capture-header]");
    expect(headerRow).not.toBeNull();
    expect(headerRow?.children.length).toBe(headCount);
    expect(headerRow?.querySelector('td[data-ref="BZ2"]')?.textContent).toBe("Ballast group");
  });

  test("B4: unsliced capture of a lower row does not render drawing overlays at absolute top coordinates", async () => {
    const rows = [
      `<row r="1">${cell("A1", "Item")}${cell("C1", "Amount")}</row>`,
      ...Array.from(
        { length: 49 },
        (_, i) =>
          `<row r="${i + 2}">${cell(`A${i + 2}`, `Row ${i + 2}`)}<c r="C${i + 2}"><v>${i + 100}</v></c></row>`,
      ),
    ];
    const drawingXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">' +
      "<xdr:twoCellAnchor>" +
      "<xdr:from><xdr:col>0</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>0</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>" +
      "<xdr:to><xdr:col>3</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>4</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to>" +
      "<xdr:sp><xdr:txBody><a:bodyPr/><a:p><a:r><a:t>Top banner shape</a:t></a:r></a:p></xdr:txBody></xdr:sp>" +
      "<xdr:clientData/>" +
      "</xdr:twoCellAnchor>" +
      "</xdr:wsDr>";
    const bytes = xlsxPackage({
      sheets: [
        {
          name: "Ledger",
          xml: `<sheetData>${rows.join("")}</sheetData><drawing r:id="rId1"/>`,
          rels: '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing1.xml"/>',
        },
      ],
      parts: [{ name: "xl/drawings/drawing1.xml", data: drawingXml }],
    });
    const interactive = await renderCapture(bytes, null, "100");
    expect(interactive.root.querySelectorAll('[data-testid="viewer-sheet-shape"]')).toHaveLength(1);
    await cleanup?.();
    cleanup = null;
    const { root } = await renderCapture(
      bytes,
      { kind: "rows", sheet: "Ledger", from: 50, to: 50, columns: { from: 2, to: 2 } },
      "148",
    );
    expect(root.querySelectorAll('[data-testid="viewer-sheet-shape"]')).toHaveLength(0);
  });

  test("Follow-up 2: CaptureRowGap uses per-column cells so citedAreaCells trims width to used slots", async () => {
    const rows = [
      `<row r="1">${cell("A1", "Item")}${cell("BZ1", "Ballast")}</row>`,
      ...Array.from(
        { length: 20 },
        (_, i) =>
          `<row r="${i + 2}">${cell(`A${i + 2}`, `R${i + 2}`)}<c r="BZ${i + 2}"><v>${i + 1}</v></c></row>`,
      ),
    ];
    const bytes = xlsxPackage({
      sheets: [
        {
          name: "Ledger",
          xml:
            '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' +
            `<sheetData>${rows.join("")}</sheetData>`,
        },
      ],
    });
    const { root, citedCells } = await renderCapture(
      bytes,
      { kind: "rows", sheet: "Ledger", from: 20, to: 20, columns: { from: 77, to: 77 } },
      "19",
    );
    const gapRow = root.querySelector("tbody tr[data-capture-row-gap]");
    expect(gapRow).not.toBeNull();
    // Should not use a single wide colSpan cell that bypasses width trimming.
    expect(gapRow?.querySelector("td[colspan]")).toBeNull();
    const headKept = citedCells?.filter((el) => el.closest("thead") !== null) ?? [];
    const gapKept =
      citedCells?.filter((el) => el.closest("tr[data-capture-row-gap]") !== null) ?? [];
    expect(gapKept.length).toBe(headKept.length);
  });
});
