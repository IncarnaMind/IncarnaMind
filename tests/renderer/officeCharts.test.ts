/**
 * Shared Office chart renderer (`OfficeChartView`, `axisScaleFor`, `SheetChartDrawing`) tests
 * (#2079): bar/line/pie geometry, axis bounds & log scale, blank handling (`gap`/`span`/`zero`),
 * reverse axes, fallback series labels, accessible `aria-label`, and unsupported-chart placeholder.
 */

import { parseHTML } from "linkedom";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";
import type { Workbook } from "../../src/core/documents/formats/grid";
import type { ChartData, ChartReadResult } from "../../src/core/documents/formats/officeChart";
import { cellIndex, type SheetDrawing } from "../../src/core/documents/formats/sheetLayout";
import * as xlsxChartSource from "../../src/core/documents/formats/xlsxChartSource";
import * as zipModule from "../../src/core/documents/formats/zip";
import { chartTextWidth } from "../../src/renderer/src/viewer/charts/chartLabels";
import { axisScaleFor } from "../../src/renderer/src/viewer/charts/chartScale";
import { OfficeChartView } from "../../src/renderer/src/viewer/charts/OfficeChartView";
import { SheetChartDrawing } from "../../src/renderer/src/viewer/SheetChartDrawing";
import { SheetDrawingsLayer } from "../../src/renderer/src/viewer/SheetGridParts";
import { Axis } from "../../src/renderer/src/viewer/sheetGeometry";
import { useSheetCharts } from "../../src/renderer/src/viewer/useSheetCharts";
import { en } from "../../src/shared/i18n/en";
import { zhCN } from "../../src/shared/i18n/zh-CN";
import { buildZip } from "../helpers/zip";

interface PlotBox {
  clipId: string;
  left: number;
  top: number;
  right: number;
  bottom: number;
}

function parseSvg(svgHtml: string) {
  const { document } = parseHTML(`<!doctype html><html><body>${svgHtml}</body></html>`);
  const svg = document.querySelector("svg");
  if (!svg) throw new Error("Missing <svg> element");
  return svg;
}

function parsePlotBox(svgHtml: string): PlotBox {
  const svg = parseSvg(svgHtml);
  const clip = svg.querySelector("clipPath");
  const rect = clip?.querySelector("rect");
  if (!clip || !rect) throw new Error("Missing plot clipPath rect in SVG");
  const clipId = clip.getAttribute("id") ?? "";
  const left = Number(rect.getAttribute("x"));
  const top = Number(rect.getAttribute("y"));
  const width = Number(rect.getAttribute("width"));
  const height = Number(rect.getAttribute("height"));
  return { clipId, left, top, right: left + width, bottom: top + height };
}

function parseClippedGroup(svgHtml: string, clipId: string) {
  const svg = parseSvg(svgHtml);
  const group = [...svg.querySelectorAll("g")].find(
    (g) => g.getAttribute("clip-path") === `url(#${clipId})`,
  );
  if (!group) throw new Error(`Missing clipped group for #${clipId}`);
  return group;
}

function parseRects(el: Element): { x: number; y: number; width: number; height: number }[] {
  return [...el.querySelectorAll("rect")].map((r) => ({
    x: Number(r.getAttribute("x")),
    y: Number(r.getAttribute("y")),
    width: Number(r.getAttribute("width")),
    height: Number(r.getAttribute("height")),
  }));
}

function parseCircles(el: Element): { cx: number; cy: number; r: number }[] {
  return [...el.querySelectorAll("circle")].map((c) => ({
    cx: Number(c.getAttribute("cx")),
    cy: Number(c.getAttribute("cy")),
    r: Number(c.getAttribute("r")),
  }));
}

function parseTexts(
  svgHtml: string,
): { x: number; y: number; anchor: string | null; fontSize: number; text: string }[] {
  const svg = parseSvg(svgHtml);
  return [...svg.querySelectorAll("text")].map((t) => ({
    x: Number(t.getAttribute("x") ?? "NaN"),
    y: Number(t.getAttribute("y") ?? "NaN"),
    anchor: t.getAttribute("text-anchor"),
    fontSize: Number(t.getAttribute("font-size") ?? "13.3"),
    text: t.textContent ?? "",
  }));
}

const translator =
  (dict: Record<string, string>) =>
  (key: string, values?: Record<string, string | number>): string => {
    let text = dict[key] ?? key;
    if (values) {
      for (const [k, v] of Object.entries(values)) text = text.replaceAll(`{${k}}`, String(v));
    }
    return text;
  };

const baseChart = (overrides: Partial<ChartData> = {}): ChartData => ({
  kind: "column",
  grouping: "clustered",
  title: "Cost by item",
  categories: ["Sensor array", "Field transport", "Solar battery bank", "Permits & insurance"],
  series: [
    {
      name: "Cost",
      values: [18450.5, 7200, 26100, 6250],
      colour: "#4472C4",
      pointColours: [null, null, null, null],
    },
  ],
  legend: "bottom",
  dataLabels: false,
  gridlines: true,
  textColour: "#595959",
  textSize: 12,
  labelSize: null,
  labelColour: null,
  gridColour: "#D9D9D9",
  axisColour: "#BFBFBF",
  labelFormat: "$#,##0.00",
  axisFormat: "$#,##0.00",
  ...overrides,
});

describe("axisScaleFor", () => {
  test("respects fixed min/max and logarithmic base-10 scales", () => {
    expect(axisScaleFor(10, 90, { min: 0, max: 100 })).toEqual({
      min: 0,
      max: 100,
      ticks: [0, 20, 40, 60, 80, 100],
    });
    expect(axisScaleFor(10, 1000, { logBase: 10 })).toEqual({
      min: 10,
      max: 1000,
      ticks: [10, 100, 1000],
      logBase: 10,
    });
  });
});

describe("OfficeChartView and SheetChartDrawing", () => {
  test("draws 4 bars, title, legend, formatted currency ticks, and accessible aria-label without tab stop", () => {
    const html = renderToStaticMarkup(
      createElement(OfficeChartView, {
        chart: baseChart(),
        width: 520,
        height: 300,
        className: "viewer-sheet-chart-svg",
        ariaLabel: "Cost by item — Column chart (Cost)",
      }),
    );
    expect(html).toContain('role="img"');
    expect(html).toContain('aria-label="Cost by item — Column chart (Cost)"');
    expect(html).not.toContain("tabindex=");
    expect(html).toContain(">Cost by item<");
    expect(html).toContain(">$30,000.00<");
    expect(html).toContain(">Cost<");
    // 4 bars inside the clipped plot group.
    const plot = parsePlotBox(html);
    expect(parseRects(parseClippedGroup(html, plot.clipId))).toHaveLength(4);
  });

  test("handles dispBlanksAs gap vs span and falls back to localized Series 1 / 系列 1", () => {
    const gapHtml = renderToStaticMarkup(
      createElement(OfficeChartView, {
        chart: baseChart({
          kind: "line",
          grouping: "standard",
          categories: ["Jan", "Feb", "Mar", "Apr", "May"],
          series: [
            { name: "", values: [10, 15, null, 20, 30], colour: "#4472C4", pointColours: [] },
          ],
          dispBlanksAs: "gap",
          axisFormat: null,
        }),
        width: 480,
        height: 260,
        seriesLabel: (n) => `系列 ${n}`,
      }),
    );
    // Gap splits the line into two <path> segments (Jan-Feb and Apr-May).
    expect(gapHtml.match(/<path /g)?.length).toBe(2);
    expect(gapHtml).toContain(">系列 1<");

    const spanHtml = renderToStaticMarkup(
      createElement(OfficeChartView, {
        chart: baseChart({
          kind: "line",
          grouping: "standard",
          categories: ["Jan", "Feb", "Mar", "Apr", "May"],
          series: [
            { name: "", values: [10, 15, null, 20, 30], colour: "#4472C4", pointColours: [] },
          ],
          dispBlanksAs: "span",
          axisFormat: null,
        }),
        width: 480,
        height: 260,
        seriesLabel: (n) => `Series ${n}`,
      }),
    );
    // Span connects across null in one continuous <path>.
    expect(spanHtml.match(/<path /g)?.length).toBe(1);
    expect(spanHtml).toContain(">Series 1<");
  });

  test("renders pie chart percentage data labels cleanly", () => {
    const html = renderToStaticMarkup(
      createElement(OfficeChartView, {
        chart: baseChart({
          kind: "pie",
          grouping: "standard",
          title: "Share",
          categories: ["East", "West"],
          series: [
            {
              name: "Share",
              values: [25, 75],
              colour: "#4472C4",
              pointColours: ["#4472C4", "#ED7D31"],
            },
          ],
          dataLabels: true,
          dataLabelPercent: true,
        }),
        width: 400,
        height: 260,
      }),
    );
    expect(html).toContain(">25%<");
    expect(html).toContain(">75%<");
  });

  test("unsupported chart placeholder shows title, plain note, and Select source cells button in EN and zh-CN without duplicate Open button", () => {
    const drawing = {
      kind: "chart" as const,
      text: "Chart 3",
      chartPart: "xl/charts/chart3.xml",
      from: { row: 1, column: 0, x: 0, y: 0 },
    };
    const result = {
      kind: "unsupported" as const,
      title: "Correlation",
      chartType: "scatter",
      reason: "unsupported-kind" as const,
      source: { sheet: "Data", top: 2, bottom: 6, left: 1, right: 2 },
    };
    const enHtml = renderToStaticMarkup(
      createElement(SheetChartDrawing, {
        drawing,
        result,
        box: { left: 0, top: 0, width: 320, height: 200 },
        width: 320,
        height: 200,
        t: translator(en as unknown as Record<string, string>) as never,
        onSelectSource: () => {},
      }),
    );
    expect(enHtml).toContain('data-testid="viewer-sheet-placeholder"');
    expect(enHtml).toContain("Correlation");
    expect(enHtml).toContain("This kind of chart isn’t shown here.");
    expect(enHtml).toContain("Select source cells");
    expect(enHtml).not.toContain("Open in default app");

    const zhHtml = renderToStaticMarkup(
      createElement(SheetChartDrawing, {
        drawing,
        result,
        box: { left: 0, top: 0, width: 320, height: 200 },
        width: 320,
        height: 200,
        t: translator(zhCN as unknown as Record<string, string>) as never,
        onSelectSource: () => {},
      }),
    );
    expect(zhHtml).toContain("这类图表暂不在此显示。");
    expect(zhHtml).toContain("选中源单元格");
  });

  test("100% stacked chart with max=1 and 0% format works in fractions with one percent sign and bars inside the plot", () => {
    const html = renderToStaticMarkup(
      createElement(OfficeChartView, {
        chart: baseChart({
          kind: "column",
          grouping: "percentStacked",
          title: "Mix",
          categories: ["Q1", "Q2"],
          series: [
            { name: "A", values: [30, 60], colour: "#4472C4", pointColours: [null, null] },
            { name: "B", values: [70, 40], colour: "#ED7D31", pointColours: [null, null] },
          ],
          valueAxis: { max: 1 },
          axisFormat: "0%",
          labelFormat: null,
        }),
        width: 480,
        height: 260,
      }),
    );
    expect(html).not.toContain("%%");
    for (const tick of ["0%", "20%", "40%", "60%", "80%", "100%"]) {
      expect(html).toContain(`>${tick}<`);
    }
    const plot = parsePlotBox(html);
    const bars = parseRects(parseClippedGroup(html, plot.clipId));
    expect(bars).toHaveLength(4);
    for (const bar of bars) {
      expect(bar.y).toBeGreaterThanOrEqual(plot.top - 0.5);
      expect(bar.y + bar.height).toBeLessThanOrEqual(plot.bottom + 0.5);
    }
  });

  test("clips bars, lines, areas and dots to the plot and starts stacked columns with min > 0 at the axis", () => {
    // Max 150 with value 210: bar stops at plot.top and never enters the title.
    const barMaxHtml = renderToStaticMarkup(
      createElement(OfficeChartView, {
        chart: baseChart({
          kind: "column",
          grouping: "clustered",
          title: "Capped",
          categories: ["A", "B"],
          series: [
            { name: "S", values: [210, 120], colour: "#4472C4", pointColours: [null, null] },
          ],
          valueAxis: { min: 0, max: 150 },
          axisFormat: null,
        }),
        width: 480,
        height: 260,
      }),
    );
    const barPlot = parsePlotBox(barMaxHtml);
    const bars = parseRects(parseClippedGroup(barMaxHtml, barPlot.clipId));
    expect(bars).toHaveLength(2);
    expect(bars[0]?.y).toBeCloseTo(barPlot.top, 4);
    for (const bar of bars) {
      expect(bar.y).toBeGreaterThanOrEqual(barPlot.top - 0.5);
      expect(bar.y + bar.height).toBeLessThanOrEqual(barPlot.bottom + 0.5);
    }

    // Min 100 with a line at 80: line path is clipped by clipPath and out-of-range dot is omitted.
    const lineMinHtml = renderToStaticMarkup(
      createElement(OfficeChartView, {
        chart: baseChart({
          kind: "line",
          grouping: "standard",
          categories: ["A", "B", "C"],
          series: [
            {
              name: "S",
              values: [140, 80, 160],
              colour: "#4472C4",
              pointColours: [null, null, null],
            },
          ],
          valueAxis: { min: 100, max: 200 },
          axisFormat: null,
        }),
        width: 480,
        height: 260,
      }),
    );
    const linePlot = parsePlotBox(lineMinHtml);
    const clippedLine = parseClippedGroup(lineMinHtml, linePlot.clipId);
    expect(clippedLine.querySelectorAll("path")).toHaveLength(1);
    // A point on the highest gridline shows its whole marker (#4925).
    expect(parseCircles(clippedLine)).toHaveLength(0);
    const circles = parseCircles(parseHTML(lineMinHtml).document.documentElement);
    expect(circles).toHaveLength(2);
    for (const dot of circles) {
      expect(dot.cy).toBeGreaterThanOrEqual(linePlot.top - 0.5);
      expect(dot.cy).toBeLessThanOrEqual(linePlot.bottom + 0.5);
    }

    // Min 100 with stacked columns: bars start at plot.bottom (the axis), never below it.
    const stackedMinHtml = renderToStaticMarkup(
      createElement(OfficeChartView, {
        chart: baseChart({
          kind: "column",
          grouping: "stacked",
          categories: ["A", "B"],
          series: [
            { name: "Base", values: [120, 60], colour: "#4472C4", pointColours: [null, null] },
            { name: "Top", values: [60, 80], colour: "#ED7D31", pointColours: [null, null] },
          ],
          valueAxis: { min: 100, max: 200 },
          axisFormat: null,
        }),
        width: 480,
        height: 260,
      }),
    );
    const stackedPlot = parsePlotBox(stackedMinHtml);
    const stackedBars = parseRects(parseClippedGroup(stackedMinHtml, stackedPlot.clipId));
    // Category B's first series (0..60) is wholly below min=100 so omitted; 3 visible segments remain.
    expect(stackedBars).toHaveLength(3);
    for (const bar of stackedBars) {
      expect(bar.y).toBeGreaterThanOrEqual(stackedPlot.top - 0.5);
      expect(bar.y + bar.height).toBeLessThanOrEqual(stackedPlot.bottom + 0.5);
    }
  });

  test("skips dense category labels cleanly (60 months, 365 days, tickLblSkip) with no adjacent overlap", () => {
    const months = Array.from({ length: 60 }, (_, i) => {
      const y = 2021 + Math.floor(i / 12);
      const m = String((i % 12) + 1).padStart(2, "0");
      return `${y}-${m}`;
    });
    const monthsHtml = renderToStaticMarkup(
      createElement(OfficeChartView, {
        chart: baseChart({
          kind: "line",
          grouping: "standard",
          title: "60 Months",
          categories: months,
          series: [
            {
              name: "Monthly",
              values: months.map((_, i) => 50 + (i % 12) * 5),
              colour: "#4472C4",
              pointColours: [],
            },
          ],
          legend: null,
          axisFormat: null,
        }),
        width: 480,
        height: 260,
      }),
    );
    const plot60 = parsePlotBox(monthsHtml);
    const xLabels60 = parseTexts(monthsHtml).filter(
      (t) => t.anchor === "middle" && t.y > plot60.bottom,
    );
    expect(xLabels60.length).toBeGreaterThanOrEqual(4);
    expect(xLabels60.length).toBeLessThan(15);
    for (const lbl of xLabels60) expect(lbl.text).not.toContain("…");
    for (let i = 1; i < xLabels60.length; i++) {
      const prev = xLabels60[i - 1];
      const curr = xLabels60[i];
      if (!prev || !curr) continue;
      const prevRight = prev.x + chartTextWidth(prev.text, prev.fontSize) / 2;
      const currLeft = curr.x - chartTextWidth(curr.text, curr.fontSize) / 2;
      expect(currLeft).toBeGreaterThanOrEqual(prevRight);
    }

    // 365 days: skipped labels never overlap, and 0 line markers drawn because points are < 10 px apart.
    const days = Array.from({ length: 365 }, (_, i) => `D${String(i + 1).padStart(3, "0")}`);
    const daysHtml = renderToStaticMarkup(
      createElement(OfficeChartView, {
        chart: baseChart({
          kind: "line",
          grouping: "standard",
          title: null,
          categories: days,
          series: [
            {
              name: "Daily",
              values: days.map((_, i) => 100 + Math.sin(i / 10) * 20),
              colour: "#4472C4",
              pointColours: [],
            },
          ],
          legend: null,
          axisFormat: null,
        }),
        width: 480,
        height: 260,
      }),
    );
    const plot365 = parsePlotBox(daysHtml);
    const xLabels365 = parseTexts(daysHtml).filter(
      (t) => t.anchor === "middle" && t.y > plot365.bottom,
    );
    expect(xLabels365.length).toBeGreaterThanOrEqual(4);
    expect(xLabels365.length).toBeLessThan(20);
    for (let i = 1; i < xLabels365.length; i++) {
      const prev = xLabels365[i - 1];
      const curr = xLabels365[i];
      if (!prev || !curr) continue;
      const prevRight = prev.x + chartTextWidth(prev.text, prev.fontSize) / 2;
      const currLeft = curr.x - chartTextWidth(curr.text, curr.fontSize) / 2;
      expect(currLeft).toBeGreaterThanOrEqual(prevRight);
    }
    expect(parseCircles(parseClippedGroup(daysHtml, plot365.clipId))).toHaveLength(0);

    // Explicit tickLblSkip=12 shows every 12th month.
    const skipHtml = renderToStaticMarkup(
      createElement(OfficeChartView, {
        chart: baseChart({
          kind: "line",
          grouping: "standard",
          title: null,
          categories: months,
          series: [
            {
              name: "Monthly",
              values: months.map((_, i) => i + 1),
              colour: "#4472C4",
              pointColours: [],
            },
          ],
          categoryLabelSkip: 12,
          legend: null,
          axisFormat: null,
        }),
        width: 480,
        height: 260,
      }),
    );
    const plotSkip = parsePlotBox(skipHtml);
    const skipLabels = parseTexts(skipHtml)
      .filter((t) => t.anchor === "middle" && t.y > plotSkip.bottom)
      .map((t) => t.text);
    expect(skipLabels).toEqual(["2021-01", "2022-01", "2023-01", "2024-01", "2025-01"]);
  });

  test("measures full-width Chinese labels and legend entries at 1 em so none overlap", () => {
    const categories = [
      "华东地区季度营收",
      "华北地区季度营收",
      "华南地区季度营收",
      "西南地区季度营收",
      "海外业务季度营收",
    ];
    const html = renderToStaticMarkup(
      createElement(OfficeChartView, {
        chart: baseChart({
          kind: "column",
          grouping: "clustered",
          title: "部门季度对比",
          categories,
          series: [
            {
              name: "甲部门",
              values: [120, 95, 110, 85, 140],
              colour: "#4472C4",
              pointColours: [],
            },
            {
              name: "乙部门",
              values: [100, 115, 90, 95, 130],
              colour: "#ED7D31",
              pointColours: [],
            },
          ],
          legend: "bottom",
          textSize: 13.3,
          axisFormat: null,
        }),
        width: 480,
        height: 280,
      }),
    );
    const plot = parsePlotBox(html);
    const texts = parseTexts(html);
    const xLabels = texts.filter((t) => t.anchor === "middle" && t.y > plot.bottom && t.y < 250);
    expect(xLabels).toHaveLength(5);
    for (let i = 1; i < xLabels.length; i++) {
      const prev = xLabels[i - 1];
      const curr = xLabels[i];
      if (!prev || !curr) continue;
      const prevRight = prev.x + chartTextWidth(prev.text, prev.fontSize) / 2;
      const currLeft = curr.x - chartTextWidth(curr.text, curr.fontSize) / 2;
      expect(currLeft).toBeGreaterThanOrEqual(prevRight);
    }

    // Legend entries "甲部门" and "乙部门": first entry's full-width text ends well before second swatch.
    const jia = texts.find((t) => t.text === "甲部门");
    const yi = texts.find((t) => t.text === "乙部门");
    expect(jia).toBeDefined();
    expect(yi).toBeDefined();
    if (jia && yi) {
      const jiaRight = jia.x + 3 * jia.fontSize;
      const swatch = yi.fontSize * 0.7;
      const yiSwatchLeft = yi.x - 6 - swatch;
      expect(yiSwatchLeft - jiaRight).toBeGreaterThanOrEqual(12);
    }
  });

  test("suppresses line dots when series.markers is false even with wide point spacing", () => {
    const html = renderToStaticMarkup(
      createElement(OfficeChartView, {
        chart: baseChart({
          kind: "line",
          grouping: "standard",
          categories: ["Q1", "Q2", "Q3", "Q4"],
          series: [
            {
              name: "Trend",
              values: [10, 20, 15, 25],
              colour: "#4472C4",
              pointColours: [],
              markers: false,
            },
          ],
          axisFormat: null,
        }),
        width: 480,
        height: 260,
      }),
    );
    const plot = parsePlotBox(html);
    expect(parseCircles(parseClippedGroup(html, plot.clipId))).toHaveLength(0);
  });

  test("useSheetCharts builds one cell index per workbook and one resolver per worked-values update across 20 charts", async () => {
    const indexSpy = vi.spyOn(xlsxChartSource, "createWorkbookCellIndex");
    const resolverSpy = vi.spyOn(xlsxChartSource, "createWorkbookChartResolver");
    const { window: domWindow, document: domDocument } = parseHTML(
      "<!doctype html><html><body></body></html>",
    );
    const prevWin = globalThis.window;
    const prevDoc = globalThis.document;
    const prevAct = (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;
    Object.assign(globalThis, {
      window: domWindow,
      document: domDocument,
      IS_REACT_ACT_ENVIRONMENT: true,
    });
    const host = domDocument.createElement("div");
    domDocument.body.appendChild(host);
    const root = createRoot(host);
    try {
      const zipEntries = Array.from({ length: 20 }, (_, i) => ({
        name: `xl/charts/chart${i + 1}.xml`,
        data: `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:lineChart><c:ser><c:idx val="0"/><c:val><c:numRef><c:f>Data!$A$1:$A$2</c:f></c:numRef></c:val></c:ser></c:lineChart><c:catAx/><c:valAx/></c:plotArea></c:chart></c:chartSpace>`,
      }));
      const bytes = new Uint8Array(buildZip(zipEntries));
      const drawings: SheetDrawing[] = zipEntries.map((e, i) => ({
        kind: "chart",
        chartPart: e.name,
        from: { row: i + 1, column: 0, x: 0, y: 0 },
      }));
      const workbook: Workbook = {
        sheets: [
          {
            name: "Data",
            rowCount: 2,
            columnCount: 1,
            cells: [{ row: 2, column: 0, value: "20", raw: 20, numeric: true }],
            merges: [],
            columnWidths: [],
          },
        ],
        truncated: false,
        hiddenSheets: [],
        rowsCut: [],
        sheetsNotRead: [],
        unreadable: [],
      };

      let latest: ReadonlyMap<string, ChartReadResult> = new Map();
      function Harness({ worked }: { worked: xlsxChartSource.WorkedCellMap | null }) {
        latest = useSheetCharts(bytes, workbook, drawings, worked);
        return null;
      }

      await act(async () => {
        root.render(createElement(Harness, { worked: null }));
      });
      for (let wait = 0; wait < 20 && latest.size < 20; wait++) {
        await act(async () => {
          await new Promise((r) => setTimeout(r, 25));
        });
      }
      expect(latest.size).toBe(20);
      expect(indexSpy).toHaveBeenCalledTimes(1);
      expect(resolverSpy).toHaveBeenCalledTimes(1);

      const worked: xlsxChartSource.WorkedCellMap = new Map([
        [
          "Data",
          {
            cells: new Map([[cellIndex(1, 0), "15"]]),
            numbers: new Map([[cellIndex(1, 0), 15]]),
          },
        ],
      ]);
      await act(async () => {
        root.render(createElement(Harness, { worked }));
      });
      // Still only 1 cell index built for the workbook, and 1 new resolver for all 20 charts!
      expect(indexSpy).toHaveBeenCalledTimes(1);
      expect(resolverSpy).toHaveBeenCalledTimes(2);
      const first = latest.get("xl/charts/chart1.xml");
      expect(first?.kind).toBe("chart");
      if (first?.kind === "chart") expect(first.data.series[0]?.values).toEqual([15, 20]);
    } finally {
      await act(async () => {
        root.unmount();
      });
      Object.assign(globalThis, {
        window: prevWin,
        document: prevDoc,
        IS_REACT_ACT_ENVIRONMENT: prevAct,
      });
      indexSpy.mockRestore();
      resolverSpy.mockRestore();
    }
  });

  test("draws zero bar value label, per-series Units/Price formats, [h]:mm duration, and workbook vs slide pie negatives", () => {
    // Blocker 8: zero keeps its value label on column and horizontal bar charts.
    const zeroHtml = renderToStaticMarkup(
      createElement(OfficeChartView, {
        chart: baseChart({
          kind: "column",
          categories: ["A", "B", "C", "D"],
          series: [{ name: "S", values: [10, 0, 15, 25], colour: "#4472C4", pointColours: [] }],
          dataLabels: true,
          labelFormat: null,
          axisFormat: null,
        }),
        width: 480,
        height: 260,
      }),
    );
    const zeroLabels = parseTexts(zeroHtml)
      .filter((t) => t.anchor === "middle")
      .map((t) => t.text);
    expect(zeroLabels).toContain("0");
    expect(zeroLabels).toContain("10");
    expect(zeroLabels).toContain("15");
    expect(zeroLabels).toContain("25");

    // Blocker 4: Units (#,##0) and Price ($0.00) each use their own format, plus [h]:mm -> 36:00.
    const mixedHtml = renderToStaticMarkup(
      createElement(OfficeChartView, {
        chart: baseChart({
          kind: "column",
          categories: ["Q1", "Q2"],
          series: [
            {
              name: "Units",
              values: [1200, 1500],
              colour: "#4472C4",
              pointColours: [],
              labelFormat: "#,##0",
            },
            {
              name: "Price",
              values: [0.45, 0.5],
              colour: "#ED7D31",
              pointColours: [],
              labelFormat: "$0.00",
            },
            {
              name: "Hours",
              values: [1.5, 2],
              colour: "#70AD47",
              pointColours: [],
              labelFormat: "[h]:mm",
            },
          ],
          dataLabels: true,
          axisFormat: "#,##0",
        }),
        width: 520,
        height: 280,
      }),
    );
    expect(mixedHtml).toContain(">1,200<");
    expect(mixedHtml).toContain(">1,500<");
    expect(mixedHtml).toContain(">$0.45<");
    expect(mixedHtml).toContain(">$0.50<");
    expect(mixedHtml).toContain(">36:00<");

    // Blocker 5: workbook pie takes |v| for slices/percentages and keeps sign on value labels; slide pie stays as on main.
    const wbPiePct = renderToStaticMarkup(
      createElement(OfficeChartView, {
        chart: baseChart({
          kind: "pie",
          grouping: "standard",
          categories: ["A", "B", "C"],
          series: [
            {
              name: "S",
              values: [50, 30, -20],
              colour: "#4472C4",
              pointColours: ["#4472C4", "#ED7D31", "#A5A5A5"],
            },
          ],
          dataLabels: true,
          dataLabelPercent: true,
          absRoundSlices: true,
        }),
        width: 400,
        height: 260,
      }),
    );
    expect(wbPiePct).toContain(">50%<");
    expect(wbPiePct).toContain(">30%<");
    expect(wbPiePct).toContain(">20%<");

    const wbPieVal = renderToStaticMarkup(
      createElement(OfficeChartView, {
        chart: baseChart({
          kind: "pie",
          grouping: "standard",
          categories: ["A", "B", "C"],
          series: [
            {
              name: "S",
              values: [50, 30, -20],
              colour: "#4472C4",
              pointColours: ["#4472C4", "#ED7D31", "#A5A5A5"],
              labelFormat: null,
            },
          ],
          dataLabels: true,
          dataLabelPercent: false,
          absRoundSlices: true,
        }),
        width: 400,
        height: 260,
      }),
    );
    expect(wbPieVal).toContain(">-20<");

    const slidePie = renderToStaticMarkup(
      createElement(OfficeChartView, {
        chart: baseChart({
          kind: "pie",
          grouping: "standard",
          categories: ["A", "B", "C"],
          series: [
            {
              name: "S",
              values: [50, 30, -20],
              colour: "#4472C4",
              pointColours: ["#4472C4", "#ED7D31", "#A5A5A5"],
            },
          ],
          dataLabels: true,
          dataLabelPercent: true,
        }),
        width: 400,
        height: 260,
      }),
    );
    expect(slidePie).toContain(">63%<");
    expect(slidePie).toContain(">38%<");
    expect(slidePie).not.toContain(">20%<");
  });

  test("draws horizontal 2021-2024 and ten Product A..J columns at 640 px completely whole without ellipsis", () => {
    const barHtml = renderToStaticMarkup(
      createElement(OfficeChartView, {
        chart: baseChart({
          kind: "bar",
          categories: ["2021", "2022", "2023", "2024"],
          series: [{ name: "S", values: [10, 20, 30, 40], colour: "#4472C4", pointColours: [] }],
          legend: null,
          textSize: null,
          axisFormat: null,
        }),
        width: 480,
        height: 260,
      }),
    );
    for (const year of ["2021", "2022", "2023", "2024"]) expect(barHtml).toContain(`>${year}<`);
    expect(barHtml).not.toContain("…");

    const products = Array.from({ length: 10 }, (_, i) => `Product ${String.fromCharCode(65 + i)}`);
    const colHtml = renderToStaticMarkup(
      createElement(OfficeChartView, {
        chart: baseChart({
          kind: "column",
          categories: products,
          series: [
            {
              name: "Sales",
              values: products.map((_, i) => (i + 1) * 10),
              colour: "#4472C4",
              pointColours: [],
            },
          ],
          legend: "bottom",
          textSize: null,
          axisFormat: null,
        }),
        width: 640,
        height: 320,
      }),
    );
    for (const name of products) expect(colHtml).toContain(`>${name}<`);
    expect(colHtml).not.toContain("…");
  });

  test("SheetDrawingsLayer keeps stable box memo so ten scroll steps draw four mounted charts once", async () => {
    const { window: domWindow, document: domDocument } = parseHTML(
      "<!doctype html><html><body></body></html>",
    );
    const prevWin = globalThis.window;
    const prevDoc = globalThis.document;
    const prevAct = (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;
    Object.assign(globalThis, {
      window: domWindow,
      document: domDocument,
      IS_REACT_ACT_ENVIRONMENT: true,
    });
    const host = domDocument.createElement("div");
    domDocument.body.appendChild(host);
    const root = createRoot(host);
    const t = translator(en as unknown as Record<string, string>) as never;
    const onSelectSource = () => {};
    const rows = new Axis(1, 100, 20, new Map());
    const cols = new Axis(0, 20, 64, new Map());
    const drawings: SheetDrawing[] = Array.from({ length: 4 }, (_, i) => ({
      kind: "chart",
      chartPart: `xl/charts/chart${i + 1}.xml`,
      from: { row: 1 + i * 5, column: 1, x: 0, y: 0 },
      to: { row: 5 + i * 5, column: 5, x: 0, y: 0 },
    }));
    const charts = new Map<string, ChartReadResult>(
      drawings.map((d) => [
        d.chartPart as string,
        { kind: "chart", data: baseChart(), source: null },
      ]),
    );
    const frozen = { rows: 0, columns: 0 };
    const origCreate = domDocument.createElement.bind(domDocument);
    let svgCreates = 0;
    const origSvgNS = domDocument.createElementNS.bind(domDocument);
    domDocument.createElementNS = ((ns: string, tag: string) => {
      if (tag === "svg") svgCreates++;
      return origSvgNS(ns, tag);
    }) as typeof domDocument.createElementNS;
    try {
      // Spy on t calls inside SheetChartDrawing (called once per chart render for ariaLabel).
      let chartRenders = 0;
      const countingT = ((key: string, values?: Record<string, string | number>) => {
        if (key.startsWith("viewer.sheet.chart.kind.")) chartRenders++;
        return (t as (k: string, v?: Record<string, string | number>) => string)(key, values);
      }) as ReturnType<typeof translator> as never;

      for (let step = 0; step <= 10; step++) {
        await act(async () => {
          root.render(
            createElement(SheetDrawingsLayer, {
              drawings,
              charts,
              rows,
              columns: cols,
              frozen,
              view: { left: 0, top: step * 10, width: 900, height: 800 },
              label: countingT,
              onSelectSource,
            }),
          );
        });
      }
      // 4 charts mounted on step 0, and 0 re-renders across the 10 scroll steps!
      expect(chartRenders).toBe(4);
      expect(svgCreates).toBe(4);
    } finally {
      domDocument.createElement = origCreate;
      domDocument.createElementNS = origSvgNS;
      await act(async () => {
        root.unmount();
      });
      Object.assign(globalThis, {
        window: prevWin,
        document: prevDoc,
        IS_REACT_ACT_ENVIRONMENT: prevAct,
      });
    }
  });

  test("useSheetCharts keeps chart place empty while worked values load and stops reading when closed mid-read", async () => {
    const { window: domWindow, document: domDocument } = parseHTML(
      "<!doctype html><html><body></body></html>",
    );
    const prevWin = globalThis.window;
    const prevDoc = globalThis.document;
    const prevAct = (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;
    Object.assign(globalThis, {
      window: domWindow,
      document: domDocument,
      IS_REACT_ACT_ENVIRONMENT: true,
    });
    const host = domDocument.createElement("div");
    domDocument.body.appendChild(host);
    const root = createRoot(host);
    try {
      const chartXml = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:barChart><c:barDir val="col"/><c:ser><c:idx val="0"/><c:val><c:numRef><c:f>Data!$A$1:$A$1</c:f></c:numRef></c:val></c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>`;
      const bytes = new Uint8Array(
        buildZip([
          { name: "xl/charts/chart1.xml", data: chartXml },
          { name: "xl/charts/chart2.xml", data: chartXml },
        ]),
      );
      const drawings: SheetDrawing[] = [
        {
          kind: "chart",
          chartPart: "xl/charts/chart1.xml",
          from: { row: 1, column: 0, x: 0, y: 0 },
        },
        {
          kind: "chart",
          chartPart: "xl/charts/chart2.xml",
          from: { row: 2, column: 0, x: 0, y: 0 },
        },
      ];
      const workbook: Workbook = {
        sheets: [
          {
            name: "Data",
            rowCount: 1,
            columnCount: 1,
            cells: [],
            merges: [],
            columnWidths: [],
            formulas: new Map([["A1", "10+5"]]),
          },
        ],
        truncated: false,
        hiddenSheets: [],
        rowsCut: [],
        sheetsNotRead: [],
        unreadable: [],
      };

      // Part 1: while workedLoading is true, chart results stay empty; draws once when worked arrives.
      let latest: ReadonlyMap<string, ChartReadResult> = new Map();
      function Harness({
        worked,
        workedLoading,
      }: {
        worked: xlsxChartSource.WorkedCellMap | null;
        workedLoading: boolean;
      }) {
        latest = useSheetCharts(
          bytes,
          workbook,
          [drawings[0] as SheetDrawing],
          worked,
          workedLoading,
        );
        return null;
      }

      await act(async () => {
        root.render(createElement(Harness, { worked: null, workedLoading: true }));
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 30));
      });
      expect(latest.size).toBe(0);

      const worked: xlsxChartSource.WorkedCellMap = new Map([
        [
          "Data",
          { cells: new Map([[cellIndex(1, 0), "15"]]), numbers: new Map([[cellIndex(1, 0), 15]]) },
        ],
      ]);
      await act(async () => {
        root.render(createElement(Harness, { worked, workedLoading: false }));
      });
      expect(latest.size).toBe(1);
      const drawn = latest.get("xl/charts/chart1.xml");
      expect(drawn?.kind === "chart" ? drawn.data.series[0]?.values : null).toEqual([15]);

      // Part 2: unmounting mid-read stops reading remaining chart parts.
      await act(async () => {
        root.unmount();
      });
      let releaseFirst!: () => void;
      const firstGate = new Promise<void>((r) => {
        releaseFirst = r;
      });
      const readParts: string[] = [];
      const openSpy = vi.spyOn(zipModule, "openPackage").mockReturnValue({
        has: () => true,
        readText: async (part: string) => {
          readParts.push(part);
          if (part === "xl/charts/chart1.xml") await firstGate;
          return chartXml;
        },
      } as never);
      const root2 = createRoot(host);
      const bytes2 = new Uint8Array(bytes);
      function Harness2() {
        useSheetCharts(bytes2, workbook, drawings, worked, false);
        return null;
      }
      await act(async () => {
        root2.render(createElement(Harness2));
      });
      expect(readParts).toEqual(["xl/charts/chart1.xml"]);
      await act(async () => {
        root2.unmount();
      });
      releaseFirst();
      await new Promise((r) => setTimeout(r, 30));
      // chart2.xml was never read after unmount.
      expect(readParts).toEqual(["xl/charts/chart1.xml"]);
      openSpy.mockRestore();
    } finally {
      Object.assign(globalThis, {
        window: prevWin,
        document: prevDoc,
        IS_REACT_ACT_ENVIRONMENT: prevAct,
      });
    }
  });
});

describe("Review round 3: General formatting, 1/2/5 axis steps, measured slide labels, and Guard 4", () => {
  test("Rule 1: General shows scientific small numbers (4.1e-7) and mixed per-point formats", () => {
    const labSvg = renderToStaticMarkup(
      createElement(OfficeChartView, {
        chart: baseChart({
          title: null,
          categories: ["s1", "s2", "s3"],
          series: [
            {
              name: "Conc",
              values: [4.1e-7, 2.2e-7, 9.8e-8],
              colour: "#4472C4",
              pointColours: [null, null, null],
              labelFormat: "General",
            },
          ],
          dataLabels: true,
          labelFormat: "General",
          axisFormat: "General",
        }),
        width: 520,
        height: 300,
      }),
    );
    const labTexts = parseTexts(labSvg).map((t) => t.text);
    expect(labTexts).toContain("4.1e-7");
    expect(labTexts).toContain("2.2e-7");
    expect(labTexts).toContain("9.8e-8");
    expect(labTexts).toContain("1e-7");
    expect(labTexts).toContain("5e-7");

    const mixedSvg = renderToStaticMarkup(
      createElement(OfficeChartView, {
        chart: baseChart({
          title: null,
          categories: ["Units", "Rate", "Share", "Orders"],
          series: [
            {
              name: "S0",
              values: [1200, 0.45, 0.5, 900],
              colour: "#4472C4",
              pointColours: [null, null, null, null],
              labelFormat: "#,##0",
              pointFormats: ["#,##0", "General", "General", "#,##0"],
            },
          ],
          dataLabels: true,
          labelFormat: "#,##0",
          axisFormat: "#,##0",
        }),
        width: 520,
        height: 300,
      }),
    );
    const mixedTexts = parseTexts(mixedSvg).map((t) => t.text);
    expect(mixedTexts).toContain("1,200");
    expect(mixedTexts).toContain("0.45");
    expect(mixedTexts).toContain("0.5");
    expect(mixedTexts).toContain("900");
  });

  test("Rule 2: axis steps use 1, 2 or 5 times 10^k (never 2.5) and step up if format cannot write the step", () => {
    expect(axisScaleFor(0, 12, undefined, "0").ticks).toEqual([0, 5, 10, 15]);
    expect(axisScaleFor(0, 0.118, undefined, "0%").ticks).toEqual([0, 0.05, 0.1, 0.15]);
    expect(axisScaleFor(0, 2, undefined, "0").ticks).toEqual([0, 1, 2]);
    expect(axisScaleFor(0, 0.02, undefined, "0%").ticks).toEqual([0, 0.01, 0.02]);
    // Slide chart without format also avoids 2.5 steps.
    expect(axisScaleFor(0, 12).ticks).toEqual([0, 5, 10, 15]);
  });

  test("Rule 4: .0% keeps decimals, horizontal 14pt bar names and 12-month column names stay uncut when room exists", () => {
    const pctSvg = renderToStaticMarkup(
      createElement(OfficeChartView, {
        chart: baseChart({
          title: null,
          categories: ["Q1", "Q2", "Q3", "Q4"],
          series: [
            {
              name: "Series 1",
              values: [0.045, 0.125, 0.4, 0.995],
              colour: "#4472C4",
              pointColours: [null, null, null, null],
              labelFormat: ".0%",
            },
          ],
          dataLabels: true,
          labelFormat: ".0%",
          axisFormat: ".0%",
        }),
        width: 538,
        height: 346,
      }),
    );
    const pctTexts = parseTexts(pctSvg).map((t) => t.text);
    expect(pctTexts).toContain("4.5%");
    expect(pctTexts).toContain("12.5%");
    expect(pctTexts).toContain("40.0%");
    expect(pctTexts).toContain("99.5%");

    const barNames = [
      "Customer acquisition cost",
      "Net revenue retention",
      "Gross margin percentage",
      "Monthly active users",
    ];
    const barSvg = renderToStaticMarkup(
      createElement(OfficeChartView, {
        chart: baseChart({
          kind: "bar",
          title: null,
          categories: barNames,
          series: [
            {
              name: "Series 1",
              values: [10, 20, 15, 25],
              colour: "#4472C4",
              pointColours: [null, null, null, null],
            },
          ],
          textSize: (1400 / 100) * (96 / 72),
        }),
        width: 538,
        height: 346,
      }),
    );
    const barTexts = parseTexts(barSvg).map((t) => t.text);
    for (const name of barNames) expect(barTexts).toContain(name);
    expect(barTexts.some((t) => t.includes("…"))).toBe(false);

    const months = [
      "Jan-24",
      "Feb-24",
      "Mar-24",
      "Apr-24",
      "May-24",
      "Jun-24",
      "Jul-24",
      "Aug-24",
      "Sep-24",
      "Oct-24",
      "Nov-24",
      "Dec-24",
    ];
    const monthSvg = renderToStaticMarkup(
      createElement(OfficeChartView, {
        chart: baseChart({
          title: null,
          categories: months,
          categoryLabelSkip: 1,
          series: [
            {
              name: "Series 1",
              values: [10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21],
              colour: "#4472C4",
              pointColours: months.map(() => null),
            },
          ],
        }),
        width: 538,
        height: 346,
      }),
    );
    const monthTexts = parseTexts(monthSvg).map((t) => t.text);
    for (const month of months) expect(monthTexts).toContain(month);
    expect(monthTexts.some((t) => t.includes("…"))).toBe(false);
  });

  test("the last name under the columns moves inside the chart instead of being cut", () => {
    const categories = Array.from(
      { length: 13 },
      (_, i) => `2024-${String((i % 12) + 1).padStart(2, "0")}`,
    );
    const svg = renderToStaticMarkup(
      createElement(OfficeChartView, {
        chart: baseChart({
          title: null,
          categories,
          series: [
            {
              name: "Series 1",
              values: categories.map((_, i) => 10 + i),
              colour: "#4472C4",
              pointColours: categories.map(() => null),
            },
          ],
        }),
        width: 300,
        height: 200,
      }),
    );
    const names = parseTexts(svg).filter((t) => t.text.startsWith("20"));
    expect(names.map((t) => t.text)).toEqual([
      "2024-01",
      "2024-04",
      "2024-07",
      "2024-10",
      "2024-01",
    ]);
    const last = names[names.length - 1];
    expect((last?.x ?? 0) + chartTextWidth("2024-01", last?.fontSize ?? 0) / 2).toBeLessThanOrEqual(
      300,
    );
  });

  test("Guard 4: OfficeChartView uses per-point formats so 3.5 in 0.0 renders 3.5 rather than 4", () => {
    const svg = renderToStaticMarkup(
      createElement(OfficeChartView, {
        chart: baseChart({
          title: null,
          categories: ["Price", "Units"],
          series: [
            {
              name: "Metrics",
              values: [3.5, 4],
              colour: "#4472C4",
              pointColours: [null, null],
              labelFormat: "0",
              pointFormats: ["0.0", "0"],
            },
          ],
          dataLabels: true,
          labelFormat: "0",
          axisFormat: "0",
        }),
        width: 480,
        height: 280,
      }),
    );
    const texts = parseTexts(svg).map((t) => t.text);
    expect(texts).toContain("3.5");
    expect(texts).toContain("4");
  });
});
