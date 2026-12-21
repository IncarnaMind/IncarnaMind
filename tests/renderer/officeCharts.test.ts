/**
 * Shared Office chart renderer (`OfficeChartView`, `axisScaleFor`, `SheetChartDrawing`) tests
 * (#2079): bar/line/pie geometry, axis bounds & log scale, blank handling (`gap`/`span`/`zero`),
 * reverse axes, fallback series labels, accessible `aria-label`, and unsupported-chart placeholder.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import type { ChartData } from "../../src/core/documents/formats/officeChart";
import { axisScaleFor } from "../../src/renderer/src/viewer/charts/chartScale";
import { OfficeChartView } from "../../src/renderer/src/viewer/charts/OfficeChartView";
import { SheetChartDrawing } from "../../src/renderer/src/viewer/SheetChartDrawing";
import { en } from "../../src/shared/i18n/en";
import { zhCN } from "../../src/shared/i18n/zh-CN";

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
    // 4 bars + 1 legend swatch = 5 <rect> elements.
    expect(html.match(/<rect /g)?.length).toBe(5);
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
});
