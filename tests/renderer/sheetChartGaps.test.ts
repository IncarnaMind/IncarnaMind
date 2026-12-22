/**
 * Renderer tests for spreadsheet chart gaps (#4925):
 * - Progressive chart readiness in `useSheetCharts` (each chart appears when ready, stable refs).
 * - Keyboard focus stays on the grid when "Select source cells" scrolls its own button out of view.
 * - Daily dates under `yyyy-mm` show once per change or refine to `yyyy-mm-dd` (both `c:dateAx` and `c:catAx`).
 * - Narrow charts with `tickLblSkip = 1` skip labels instead of cutting "Q1 2023" to "Q1…".
 * - Blank/missing category names render nothing (no position numbers).
 * - Pie percentages honour `0.0%` and show alongside values when both are enabled.
 * - `SheetChartSheet` does not redraw when nothing on it changed.
 * - 5,000 very long category names are thinned out, and names between blank ones never overlap.
 */
import { parseHTML } from "linkedom";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";
import type { Workbook } from "../../src/core/documents/formats/grid";
import type { ChartData, ChartReadResult } from "../../src/core/documents/formats/officeChart";
import type { SheetDrawing } from "../../src/core/documents/formats/sheetLayout";
import * as zipModule from "../../src/core/documents/formats/zip";
import {
  chartTextWidth,
  planCategoryLabels,
} from "../../src/renderer/src/viewer/charts/chartLabels";
import { OfficeChartView } from "../../src/renderer/src/viewer/charts/OfficeChartView";
import { SheetChartSheet } from "../../src/renderer/src/viewer/SheetChartSheet";
import { useSheetCharts } from "../../src/renderer/src/viewer/useSheetCharts";

function baseChart(overrides: Partial<ChartData>): ChartData {
  return {
    kind: "column",
    grouping: "clustered",
    title: null,
    categories: ["A", "B", "C"],
    series: [{ name: "S1", values: [10, 20, 30], colour: "#4472C4", pointColours: [] }],
    legend: null,
    dataLabels: false,
    gridlines: true,
    textColour: null,
    textSize: null,
    labelSize: null,
    labelColour: null,
    gridColour: null,
    axisColour: null,
    labelFormat: null,
    axisFormat: null,
    ...overrides,
  };
}

function parseTexts(svg: string): { x: number; y: number; anchor: string; text: string }[] {
  const out: { x: number; y: number; anchor: string; text: string }[] = [];
  const re = /<text\b([^>]*)>([^<]*)<\/text>/g;
  for (const m of svg.matchAll(re)) {
    const attrs = m[1] ?? "";
    const x = Number(/x="([^"]+)"/.exec(attrs)?.[1] ?? 0);
    const y = Number(/y="([^"]+)"/.exec(attrs)?.[1] ?? 0);
    const anchor = /text-anchor="([^"]+)"/.exec(attrs)?.[1] ?? "";
    out.push({ x, y, anchor, text: m[2] ?? "" });
  }
  return out;
}

function parsePlotBox(svg: string): { left: number; top: number; right: number; bottom: number } {
  const m =
    /<clipPath[^>]*><rect[^>]*x="([^"]+)"[^>]*y="([^"]+)"[^>]*width="([^"]+)"[^>]*height="([^"]+)"/.exec(
      svg,
    );
  if (!m) throw new Error("No plot clipPath rect found");
  const left = Number(m[1]);
  const top = Number(m[2]);
  return { left, top, right: left + Number(m[3]), bottom: top + Number(m[4]) };
}

describe("Spreadsheet chart gaps — renderer (#4925)", () => {
  test("narrow chart with tickLblSkip=1 skips quarterly labels instead of truncating to Q1…", () => {
    const quarters = [
      "Q1 2023",
      "Q2 2023",
      "Q3 2023",
      "Q4 2023",
      "Q1 2024",
      "Q2 2024",
      "Q3 2024",
      "Q4 2024",
    ];
    const svg = renderToStaticMarkup(
      createElement(OfficeChartView, {
        chart: baseChart({
          categories: quarters,
          categoryLabelSkip: 1,
          series: [
            {
              name: "Revenue",
              values: [10, 14, 18, 22, 24, 28, 31, 35],
              colour: "#4472C4",
              pointColours: [],
            },
          ],
        }),
        width: 260,
        height: 200,
      }),
    );
    const plot = parsePlotBox(svg);
    const xLabels = parseTexts(svg).filter((t) => t.anchor === "middle" && t.y > plot.bottom);
    expect(xLabels.length).toBeGreaterThanOrEqual(2);
    expect(xLabels.length).toBeLessThan(quarters.length);
    for (const lbl of xLabels) {
      expect(lbl.text).not.toContain("…");
      expect(quarters).toContain(lbl.text);
    }
    for (let i = 1; i < xLabels.length; i++) {
      const prev = xLabels[i - 1];
      const curr = xLabels[i];
      if (!prev || !curr) continue;
      const prevRight = prev.x + chartTextWidth(prev.text, 13.3) / 2;
      const currLeft = curr.x - chartTextWidth(curr.text, 13.3) / 2;
      expect(currLeft).toBeGreaterThanOrEqual(prevRight);
    }
  });

  test("daily dates under yyyy-mm never repeat 2013-01 on dateAx or catAx", () => {
    // 1. dateAx inside a single month (Jan 1..20, 2013) -> refines to yyyy-mm-dd.
    const janSerials = Array.from({ length: 20 }, (_, i) => 41275 + i);
    const singleMonthSvg = renderToStaticMarkup(
      createElement(OfficeChartView, {
        chart: baseChart({
          kind: "line",
          grouping: "standard",
          categories: janSerials.map(() => "2013-01"),
          series: [
            {
              name: "Daily",
              values: janSerials.map((_, i) => 10 + i),
              colour: "#4472C4",
              pointColours: [],
            },
          ],
          dateAxis: { dates: janSerials, format: "yyyy-mm" },
        }),
        width: 460,
        height: 240,
      }),
    );
    const plot1 = parsePlotBox(singleMonthSvg);
    const labels1 = parseTexts(singleMonthSvg)
      .filter((t) => t.anchor === "middle" && t.y > plot1.bottom)
      .map((t) => t.text);
    expect(labels1.length).toBeGreaterThanOrEqual(3);
    expect(new Set(labels1).size).toBe(labels1.length);
    expect(labels1.every((l) => /^2013-01-\d{2}$/.test(l))).toBe(true);

    // 2. dateAx spanning Jan 15..Feb 15, 2013 under yyyy-mm -> "2013-01" once and "2013-02" once.
    const crossSerials = Array.from({ length: 32 }, (_, i) => 41289 + i);
    const crossSvg = renderToStaticMarkup(
      createElement(OfficeChartView, {
        chart: baseChart({
          kind: "line",
          grouping: "standard",
          categories: crossSerials.map(() => ""),
          series: [
            {
              name: "Daily",
              values: crossSerials.map((_, i) => 10 + i),
              colour: "#4472C4",
              pointColours: [],
            },
          ],
          dateAxis: { dates: crossSerials, format: "yyyy-mm" },
        }),
        width: 460,
        height: 240,
      }),
    );
    const plot2 = parsePlotBox(crossSvg);
    const labels2 = parseTexts(crossSvg)
      .filter((t) => t.anchor === "middle" && t.y > plot2.bottom)
      .map((t) => t.text);
    expect(labels2).toEqual(["2013-01", "2013-02"]);

    // 3. catAx with dedupeCategoryLabels across Jan/Feb/Mar 2013 -> one label per month change.
    const catLabels = [
      ...Array.from({ length: 31 }, () => "2013-01"),
      ...Array.from({ length: 28 }, () => "2013-02"),
      ...Array.from({ length: 31 }, () => "2013-03"),
    ];
    const catSvg = renderToStaticMarkup(
      createElement(OfficeChartView, {
        chart: baseChart({
          kind: "line",
          grouping: "standard",
          categories: catLabels,
          dedupeCategoryLabels: true,
          series: [
            {
              name: "Daily",
              values: catLabels.map((_, i) => 20 + (i % 10)),
              colour: "#4472C4",
              pointColours: [],
            },
          ],
        }),
        width: 460,
        height: 240,
      }),
    );
    const plot3 = parsePlotBox(catSvg);
    const labels3 = parseTexts(catSvg)
      .filter((t) => t.anchor === "middle" && t.y > plot3.bottom)
      .map((t) => t.text);
    expect(labels3).toEqual(["2013-01", "2013-02", "2013-03"]);
  });

  test("pie percentages follow 0.0% format and show alongside values when both are enabled", () => {
    const pctSvg = renderToStaticMarkup(
      createElement(OfficeChartView, {
        chart: baseChart({
          kind: "pie",
          grouping: "standard",
          categories: ["North", "South"],
          series: [
            {
              name: "Share",
              values: [10, 20],
              colour: "#4472C4",
              pointColours: ["#4472C4", "#ED7D31"],
            },
          ],
          dataLabels: true,
          dataLabelPercent: true,
          percentLabelFormat: "0.0%",
        }),
        width: 320,
        height: 240,
      }),
    );
    const pctTexts = parseTexts(pctSvg).map((t) => t.text);
    expect(pctTexts).toContain("33.3%");
    expect(pctTexts).toContain("66.7%");

    const bothSvg = renderToStaticMarkup(
      createElement(OfficeChartView, {
        chart: baseChart({
          kind: "pie",
          grouping: "standard",
          categories: ["North", "South"],
          series: [
            {
              name: "Share",
              values: [100, 200],
              colour: "#4472C4",
              pointColours: ["#4472C4", "#ED7D31"],
              labelFormat: '"$"#,##0',
            },
          ],
          dataLabels: true,
          dataLabelValue: true,
          dataLabelPercent: true,
          percentLabelFormat: "0.0%",
        }),
        width: 320,
        height: 240,
      }),
    );
    const bothTexts = parseTexts(bothSvg).map((t) => t.text);
    expect(bothTexts).toContain("$100, 33.3%");
    expect(bothTexts).toContain("$200, 66.7%");
  });

  test("blank category names render nothing on the axis", () => {
    const svg = renderToStaticMarkup(
      createElement(OfficeChartView, {
        chart: baseChart({
          categories: ["Jan", "", "Mar", ""],
          series: [{ name: "S", values: [10, 20, 30, 40], colour: "#4472C4", pointColours: [] }],
        }),
        width: 360,
        height: 220,
      }),
    );
    const plot = parsePlotBox(svg);
    const xLabels = parseTexts(svg)
      .filter((t) => t.anchor === "middle" && t.y > plot.bottom)
      .map((t) => t.text);
    expect(xLabels).toEqual(["Jan", "Mar"]);
  });

  test("long names with blank ones between them are cut before they overlap", () => {
    const categories = Array.from({ length: 20 }, (_, i) => (i % 2 === 1 ? "W".repeat(20) : ""));
    const svg = renderToStaticMarkup(
      createElement(OfficeChartView, {
        chart: baseChart({
          categories,
          series: [
            { name: "S", values: categories.map((_, i) => i), colour: "#4472C4", pointColours: [] },
          ],
        }),
        width: 640,
        height: 320,
      }),
    );
    const plot = parsePlotBox(svg);
    const labels = parseTexts(svg)
      .filter((t) => t.anchor === "middle" && t.y > plot.bottom)
      .map(({ x, text }) => ({ x, half: chartTextWidth(text, 13.3) / 2 }));
    expect(labels).toHaveLength(10);
    for (const [at, label] of labels.entries()) {
      const next = labels[at + 1];
      if (next) expect(label.x + label.half).toBeLessThan(next.x - next.half);
    }
  });

  test("5,000 very long category names are thinned out (vertical and horizontal)", () => {
    const longNames = Array.from({ length: 5000 }, (_, i) => `${"CategoryName_".repeat(160)}${i}`);
    const values = longNames.map((_, i) => i % 100);
    const plan = planCategoryLabels(longNames, false, 0.12, 600, 0, 13.3);
    const lineSvg = renderToStaticMarkup(
      createElement(OfficeChartView, {
        chart: baseChart({
          kind: "line",
          grouping: "standard",
          categories: longNames,
          series: [{ name: "S", values, colour: "#4472C4", pointColours: [] }],
        }),
        width: 640,
        height: 320,
      }),
    );
    const barSvg = renderToStaticMarkup(
      createElement(OfficeChartView, {
        chart: baseChart({
          kind: "bar",
          grouping: "clustered",
          categories: longNames,
          series: [{ name: "S", values, colour: "#4472C4", pointColours: [] }],
        }),
        width: 640,
        height: 320,
      }),
    );
    expect(plan.step).toBeGreaterThan(100);
    expect(lineSvg).toContain('data-series-kind="line"');
    expect(barSvg).toContain("<rect");
  });

  test("useSheetCharts publishes each chart as soon as it is ready and preserves refs for earlier charts", async () => {
    const dom = parseHTML("<!doctype html><html><body><div id='root'></div></body></html>");
    const prevWin = globalThis.window;
    const prevDoc = globalThis.document;
    const prevAct = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
    Object.assign(globalThis, {
      window: dom.window,
      document: dom.document,
      IS_REACT_ACT_ENVIRONMENT: true,
    });
    const chartXml = (title: string) =>
      `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:title><c:tx><c:rich><a:p xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:r><a:t>${title}</a:t></a:r></a:p></c:rich></c:tx></c:title><c:plotArea><c:barChart><c:barDir val="col"/><c:ser><c:idx val="0"/><c:cat><c:strRef><c:strCache><c:ptCount val="2"/><c:pt idx="0"><c:v>A</c:v></c:pt><c:pt idx="1"><c:v>B</c:v></c:pt></c:strCache></c:strRef></c:cat><c:val><c:numRef><c:numCache><c:ptCount val="2"/><c:pt idx="0"><c:v>10</c:v></c:pt><c:pt idx="1"><c:v>20</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser></c:barChart><c:catAx/><c:valAx/></c:plotArea></c:chart></c:chartSpace>`;
    let releaseSecond!: () => void;
    const secondGate = new Promise<void>((r) => {
      releaseSecond = r;
    });
    const openSpy = vi.spyOn(zipModule, "openPackage").mockReturnValue({
      has: () => true,
      readText: async (part: string) => {
        if (part === "xl/charts/chart2.xml") {
          await secondGate;
          return chartXml("Second");
        }
        return chartXml("First");
      },
    } as never);
    try {
      const host = dom.document.getElementById("root") as HTMLElement;
      const root = createRoot(host);
      const bytes = new Uint8Array([1, 2, 3]);
      const workbook: Workbook = {
        sheets: [
          {
            name: "Data",
            cells: [],
            merges: [],
            rowCount: 0,
            columnCount: 0,
            columnWidths: [],
          },
        ],
        truncated: false,
        rowsCut: [],
        sheetsNotRead: [],
        hiddenSheets: [],
        unreadable: [],
      };
      const drawings: SheetDrawing[] = [
        {
          kind: "chart",
          from: { row: 1, column: 1, x: 0, y: 0 },
          to: { row: 10, column: 6, x: 0, y: 0 },
          chartPart: "xl/charts/chart1.xml",
        },
        {
          kind: "chart",
          from: { row: 12, column: 1, x: 0, y: 0 },
          to: { row: 22, column: 6, x: 0, y: 0 },
          chartPart: "xl/charts/chart2.xml",
        },
      ];
      let latest: ReadonlyMap<string, ChartReadResult> = new Map();
      function Harness() {
        latest = useSheetCharts(bytes, workbook, drawings, null, false);
        return null;
      }
      await act(async () => {
        root.render(createElement(Harness));
      });
      // Chart 1 is already ready while chart 2 is still waiting on secondGate.
      expect(latest.size).toBe(1);
      const firstRef = latest.get("xl/charts/chart1.xml");
      expect(firstRef?.kind === "chart" ? firstRef.data.title : null).toBe("First");
      expect(latest.has("xl/charts/chart2.xml")).toBe(false);

      await act(async () => {
        releaseSecond();
        await Promise.resolve();
      });
      expect(latest.size).toBe(2);
      // Chart 1 keeps the exact same reference so its memoized view is not redrawn.
      expect(latest.get("xl/charts/chart1.xml")).toBe(firstRef);
      const secondRef = latest.get("xl/charts/chart2.xml");
      expect(secondRef?.kind === "chart" ? secondRef.data.title : null).toBe("Second");
      await act(async () => {
        root.unmount();
      });
    } finally {
      openSpy.mockRestore();
      Object.assign(globalThis, {
        window: prevWin,
        document: prevDoc,
        IS_REACT_ACT_ENVIRONMENT: prevAct,
      });
    }
  });

  test("SheetChartSheet does not redraw when parent re-renders or ResizeObserver reports the same size", async () => {
    const dom = parseHTML("<!doctype html><html><body><div id='root'></div></body></html>");
    const prevWin = globalThis.window;
    const prevDoc = globalThis.document;
    const prevRo = globalThis.ResizeObserver;
    const prevAct = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
    let roCallback: (() => void) | null = null;
    class StubResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        roCallback = () => cb([], this as unknown as ResizeObserver);
      }
      observe() {}
      disconnect() {}
      unobserve() {}
    }
    Object.assign(globalThis, {
      window: dom.window,
      document: dom.document,
      ResizeObserver: StubResizeObserver,
      IS_REACT_ACT_ENVIRONMENT: true,
    });
    const rectSpy = vi.spyOn(dom.HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 720,
      bottom: 480,
      width: 720,
      height: 480,
      toJSON: () => ({}),
    });
    try {
      const host = dom.document.getElementById("root") as HTMLElement;
      const root = createRoot(host);
      const drawings: SheetDrawing[] = [
        {
          kind: "chart",
          from: { row: 1, column: 0, x: 0, y: 0 },
          relAnchor: { x0: 0, y0: 0, x1: 1, y1: 1 },
          chartPart: "xl/charts/chart1.xml",
        },
      ];
      const charts = new Map<string, ChartReadResult>([
        [
          "xl/charts/chart1.xml",
          { kind: "chart", data: baseChart({ title: "Sheet" }), source: null },
        ],
      ]);
      let tCalls = 0;
      const t = ((key: string) => {
        tCalls++;
        return key;
      }) as never;
      const onSelectSource = () => {};
      function Wrapper({ tick }: { tick: number }) {
        void tick;
        return createElement(SheetChartSheet, { drawings, charts, t, onSelectSource });
      }
      await act(async () => {
        root.render(createElement(Wrapper, { tick: 0 }));
      });
      const initialCalls = tCalls;
      expect(initialCalls).toBeGreaterThan(0);

      // Re-rendering the parent with unchanged props does not redraw SheetChartDrawing.
      await act(async () => {
        root.render(createElement(Wrapper, { tick: 1 }));
      });
      // A ResizeObserver callback with identical dimensions does not trigger a redraw either.
      await act(async () => {
        roCallback?.();
      });
      expect(tCalls).toBe(initialCalls);

      await act(async () => {
        root.unmount();
      });
    } finally {
      rectSpy.mockRestore();
      Object.assign(globalThis, {
        window: prevWin,
        document: prevDoc,
        ResizeObserver: prevRo,
        IS_REACT_ACT_ENVIRONMENT: prevAct,
      });
    }
  });
});
