/**
 * Renderer geometry assertions for combination charts (dual axes, painter's order, one legend) and
 * time axes (`c:dateAx` proportional date spacing, chronological ordering, 1904 epoch, even-step
 * ticks, and bar width bounded by the shortest step between dates) (#4908).
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import type { ChartData } from "../../src/core/documents/formats/officeChart";
import { OfficeChartView } from "../../src/renderer/src/viewer/charts/OfficeChartView";
import { SheetChartDrawing } from "../../src/renderer/src/viewer/SheetChartDrawing";
import { translate } from "../../src/shared/i18n";

function parsePlotBox(svg: string): {
  left: number;
  top: number;
  right: number;
  bottom: number;
  clipId: string;
} {
  const m = svg.match(
    /<clipPath id="([^"]+)"><rect x="([^"]+)" y="([^"]+)" width="([^"]+)" height="([^"]+)"/,
  );
  if (!m) throw new Error("No clipPath plot box found.");
  const left = Number(m[2]);
  const top = Number(m[3]);
  return { clipId: m[1] ?? "", left, top, right: left + Number(m[4]), bottom: top + Number(m[5]) };
}

function parseNums(svg: string, re: RegExp): Record<string, number>[] {
  const out: Record<string, number>[] = [];
  for (const m of svg.matchAll(re)) {
    const tag = m[0];
    const attrs: Record<string, number> = {};
    for (const a of tag.matchAll(/\b(x|y|cx|cy|width|height|x1|x2|y1|y2)="([^"]+)"/g)) {
      attrs[a[1] ?? ""] = Number(a[2]);
    }
    out.push(attrs);
  }
  return out;
}

function baseCombo(overrides: Partial<ChartData> = {}): ChartData {
  return {
    kind: "combo",
    grouping: "clustered",
    title: "Revenue & Margin",
    categories: ["Q1", "Q2", "Q3"],
    series: [
      {
        name: "Revenue",
        kind: "column",
        grouping: "clustered",
        axis: "primary",
        values: [100, 200, 300],
        colour: "#4472C4",
        pointColours: [null, null, null],
      },
      {
        name: "Margin",
        kind: "line",
        grouping: "standard",
        axis: "secondary",
        values: [0.1, 0.2, 0.3],
        colour: "#ED7D31",
        pointColours: [null, null, null],
      },
    ],
    legend: "bottom",
    dataLabels: false,
    gridlines: true,
    textColour: "#333333",
    textSize: 12,
    labelSize: null,
    labelColour: null,
    gridColour: "#D9D9D9",
    axisColour: "#BFBFBF",
    labelFormat: null,
    axisFormat: '"$"#,##0',
    valueAxis: { min: 0, max: 300 },
    secondaryAxis: {
      scale: { min: 0, max: 0.3 },
      axisFormat: "0%",
    },
    ...overrides,
  };
}

describe("combo charts and dual value axes (#4908)", () => {
  // protects=columns measure on left primary axis, line measures on right secondary axis, right axis renders with its own format, one legend lists all series, and line paints above columns; fails_when=line uses primary scale or misses right axis
  test("draws columns on left axis and line on right secondary axis with verified y-positions", () => {
    const svg = renderToStaticMarkup(
      createElement(OfficeChartView, { chart: baseCombo(), width: 600, height: 320 }),
    );
    const plot = parsePlotBox(svg);
    const plotH = plot.bottom - plot.top;

    // Both axes have their own formatted labels, left on primary and right on secondary.
    expect(svg).toContain('data-axis="primary">$300<');
    expect(svg).toContain('data-axis="secondary">30%<');
    expect(svg).toContain('data-axis="secondary">0%<');

    // Primary columns: values [100, 200, 300] on 0..300 -> heights [1/3, 2/3, 1] of plotH.
    const cols = parseNums(svg, /<rect[^>]*data-series-kind="column"[^>]*>/g);
    expect(cols).toHaveLength(3);
    expect(cols[0]?.height ?? 0).toBeCloseTo(plotH / 3, 1);
    expect(cols[1]?.height ?? 0).toBeCloseTo((2 * plotH) / 3, 1);
    expect(cols[2]?.height ?? 0).toBeCloseTo(plotH, 1);

    // Secondary line dots: values [0.1, 0.2, 0.3] on 0..0.3 -> cy at [2/3, 1/3, 0] from plot.top!
    // (If mistakenly measured on 0..300 primary axis, cy would be ~plot.bottom.)
    const dots = parseNums(svg, /<circle[^>]*data-series-kind="line"[^>]*>/g);
    expect(dots).toHaveLength(3);
    expect(dots[0]?.cy ?? 0).toBeCloseTo(plot.bottom - plotH / 3, 1);
    expect(dots[1]?.cy ?? 0).toBeCloseTo(plot.bottom - (2 * plotH) / 3, 1);
    expect(dots[2]?.cy ?? 0).toBeCloseTo(plot.top, 1);

    // Painter's order: line path renders after column rects so the line sits on top.
    const lastColIdx = svg.lastIndexOf('data-series-kind="column"');
    const linePathIdx = svg.indexOf('data-series-kind="line"');
    expect(linePathIdx).toBeGreaterThan(lastColIdx);

    // One legend lists both series.
    expect(svg).toContain(">Revenue<");
    expect(svg).toContain(">Margin<");
  });

  // protects=column + area + line combo paints areas first, then columns, then lines; fails_when=areas cover columns or lines
  test("draws area + column + line combo in painter's order", () => {
    const chart = baseCombo({
      series: [
        {
          name: "Baseline",
          kind: "area",
          grouping: "standard",
          axis: "primary",
          values: [80, 120, 160],
          colour: "#A5A5A5",
          pointColours: [null, null, null],
        },
        ...baseCombo().series,
      ],
    });
    const svg = renderToStaticMarkup(
      createElement(OfficeChartView, { chart, width: 600, height: 320 }),
    );
    const areaIdx = svg.indexOf('data-series-kind="area"');
    const colIdx = svg.indexOf('data-series-kind="column"');
    const lineIdx = svg.indexOf('data-series-kind="line"');
    expect(areaIdx).toBeGreaterThan(0);
    expect(colIdx).toBeGreaterThan(areaIdx);
    expect(lineIdx).toBeGreaterThan(colIdx);
    expect(svg).toContain(">Baseline<");
  });

  // protects=stacked amounts and shares of a whole on one axis each stand on the axis; fails_when=the shares are drawn on top of the amounts
  test.each(["column", "area", "line"] as const)(
    "%s groups stacked by amount and by share stay apart",
    (kind) => {
      const series = (name: string, grouping: "stacked" | "percentStacked") => ({
        name,
        kind,
        grouping,
        axis: "primary" as const,
        values: [100, 100],
        colour: "#4472C4",
        pointColours: [null, null],
        dataLabels: true,
      });
      const chart = baseCombo({
        categories: ["Q1", "Q2"],
        series: [series("Amount", "stacked"), series("Share", "percentStacked")],
        axisFormat: null,
        valueAxis: undefined,
        secondaryAxis: undefined,
      });
      const svg = renderToStaticMarkup(
        createElement(OfficeChartView, { chart, width: 600, height: 320 }),
      );
      const plot = parsePlotBox(svg);
      const ticks = [...svg.matchAll(/data-axis="primary">([\d.]+)</g)].map((m) => Number(m[1]));
      expect(Math.max(...ticks)).toBe(100);
      const lowest =
        kind === "column"
          ? parseNums(svg, /<rect[^>]*data-series-kind="column"[^>]*>/g).slice(2)
          : [...svg.matchAll(/<path d="M[\d.]+ ([\d.]+)/g)]
              .slice(1)
              .map((m) => ({ y: Number(m[1]) }));
      expect(lowest.length).toBeGreaterThan(0);
      for (const { y } of lowest)
        expect(plot.bottom - (y ?? 0)).toBeCloseTo((plot.bottom - plot.top) / 100, 1);
    },
  );

  // protects=SheetChartDrawing renders combo charts with localized English and Chinese aria-labels; fails_when=combo kind lacks i18n text
  test("SheetChartDrawing labels combo charts in English and Chinese", () => {
    const drawing = {
      kind: "chart" as const,
      chartPart: "xl/charts/chart1.xml",
      from: { row: 1, column: 0, x: 0, y: 0 },
    };
    const result = { kind: "chart" as const, data: baseCombo(), source: null };
    const enHtml = renderToStaticMarkup(
      createElement(SheetChartDrawing, {
        drawing,
        result,
        box: { left: 0, top: 0, width: 480, height: 280 },
        width: 480,
        height: 280,
        t: (key, params) => translate("en", key, params),
      }),
    );
    const zhHtml = renderToStaticMarkup(
      createElement(SheetChartDrawing, {
        drawing,
        result,
        box: { left: 0, top: 0, width: 480, height: 280 },
        width: 480,
        height: 280,
        t: (key, params) => translate("zh-CN", key, params),
      }),
    );
    expect(enHtml).toContain("Combo chart: Revenue, Margin");
    expect(zhHtml).toContain("组合图: Revenue, Margin");
  });
});

describe("time axis (c:dateAx) geometry (#4908)", () => {
  // protects=irregular dates space proportionally by elapsed days (not evenly) and draw evenly-stepped date ticks; fails_when=points sit at equal categorical distances
  test("spaces irregular dates proportionally and orders out-of-order dates chronologically", () => {
    // 1900 epoch: 2024-01-01 = 45292, 2024-01-02 = 45293, 2024-03-01 = 45352 (60-day span; 2024 is leap year).
    // Deliberately given out of order: Mar 1, Jan 1, Jan 2.
    const chart: ChartData = {
      kind: "line",
      grouping: "standard",
      title: "Irregular dates",
      categories: ["2024-03-01", "2024-01-01", "2024-01-02"],
      series: [
        {
          name: "Level",
          values: [300, 100, 150],
          colour: "#4472C4",
          pointColours: [null, null, null],
        },
      ],
      legend: "bottom",
      dataLabels: false,
      gridlines: true,
      textColour: "#333333",
      textSize: 12,
      labelSize: null,
      labelColour: null,
      gridColour: "#D9D9D9",
      axisColour: "#BFBFBF",
      labelFormat: null,
      axisFormat: null,
      valueAxis: { min: 0, max: 300 },
      dateAxis: {
        dates: [45352, 45292, 45293],
        format: "yyyy-mm-dd",
      },
    };
    const svg = renderToStaticMarkup(
      createElement(OfficeChartView, { chart, width: 640, height: 320 }),
    );
    const plot = parsePlotBox(svg);
    const plotH = plot.bottom - plot.top;

    // Path vertices must follow chronological order: Jan 1 (100) -> Jan 2 (150) -> Mar 1 (300).
    const pathMatch = svg.match(/<path d="([^"]+)"[^>]*data-series-kind="line"/);
    expect(pathMatch).not.toBeNull();
    const coords = [...(pathMatch?.[1] ?? "").matchAll(/[ML]([\d.-]+) ([\d.-]+)/g)].map((m) => ({
      x: Number(m[1]),
      y: Number(m[2]),
    }));
    expect(coords).toHaveLength(3);
    expect(coords[0]?.x ?? 0).toBeLessThan(coords[1]?.x ?? 0);
    expect(coords[1]?.x ?? 0).toBeLessThan(coords[2]?.x ?? 0);

    // Distance ratio (Jan 2 - Jan 1) / (Mar 1 - Jan 1) must be 1/60, NOT 1/2!
    const ratio =
      ((coords[1]?.x ?? 0) - (coords[0]?.x ?? 0)) / ((coords[2]?.x ?? 0) - (coords[0]?.x ?? 0));
    expect(ratio).toBeCloseTo(1 / 60, 3);

    // Y positions match sorted values: 100 (1/3 up), 150 (1/2 up), 300 (top).
    expect(coords[0]?.y ?? 0).toBeCloseTo(plot.bottom - plotH / 3, 1);
    expect(coords[1]?.y ?? 0).toBeCloseTo(plot.bottom - plotH / 2, 1);
    expect(coords[2]?.y ?? 0).toBeCloseTo(plot.top, 1);

    // Evenly stepped calendar ticks: 2024-01-01, 2024-02-01, 2024-03-01.
    expect(svg).toContain(">2024-01-01<");
    expect(svg).toContain(">2024-02-01<");
    expect(svg).toContain(">2024-03-01<");
  });

  // protects=bars on a time axis stay as wide as the shortest step between two dates allows without overlapping; fails_when=bars overlap on adjacent dates
  test("bounds column widths to the shortest step between dates so adjacent bars never overlap", () => {
    const chart: ChartData = {
      kind: "column",
      grouping: "clustered",
      title: "Daily + Monthly Bars",
      categories: ["2024-01-01", "2024-01-02", "2024-03-01"],
      series: [
        {
          name: "Calls",
          values: [10, 20, 30],
          colour: "#4472C4",
          pointColours: [null, null, null],
        },
      ],
      legend: null,
      dataLabels: false,
      gridlines: true,
      textColour: "#333333",
      textSize: 12,
      labelSize: null,
      labelColour: null,
      gridColour: "#D9D9D9",
      axisColour: "#BFBFBF",
      labelFormat: null,
      axisFormat: null,
      dateAxis: {
        dates: [45292, 45293, 45352],
        format: "yyyy-mm-dd",
      },
    };
    const svg = renderToStaticMarkup(
      createElement(OfficeChartView, { chart, width: 640, height: 320 }),
    );
    const bars = parseNums(svg, /<rect[^>]*data-series-kind="column"[^>]*>/g).sort(
      (a, b) => (a.x ?? 0) - (b.x ?? 0),
    );
    expect(bars).toHaveLength(3);
    const b0 = bars[0] as { x: number; width: number };
    const b1 = bars[1] as { x: number; width: number };
    const b2 = bars[2] as { x: number; width: number };
    // Bars at Jan 1 and Jan 2 do not overlap, and bar width stays strictly below the 1-day pitch.
    expect(b0.width).toBeGreaterThan(0);
    expect(b0.x + b0.width).toBeLessThan(b1.x);
    expect(b0.width).toBeLessThan(b1.x - b0.x);
    // And Mar 1 stands ~59x further right than the Jan 1 -> Jan 2 gap.
    const gap1 = b1.x - b0.x;
    const gap2 = b2.x - b1.x;
    expect(gap2 / gap1).toBeCloseTo(59, 0);
  });

  // protects=columns of days closer than a pixel keep to their own day, and far-apart ones can still be seen; fails_when=a day's columns cover the days beside it, or are too thin to see
  test("columns of close days stay within a pixel or their day", () => {
    const columns = (dates: number[], names: string[]) => {
      const chart: ChartData = {
        ...baseCombo(),
        kind: "column",
        categories: dates.map(String),
        series: names.map((name) => ({
          name,
          values: dates.map(() => 10),
          colour: "#4472C4",
          pointColours: dates.map(() => null),
        })),
        secondaryAxis: undefined,
        dateAxis: { dates, format: "yyyy-mm-dd" },
      };
      const svg = renderToStaticMarkup(
        createElement(OfficeChartView, { chart, width: 640, height: 320 }),
      );
      const plot = parsePlotBox(svg);
      const width = parseNums(svg, /<rect[^>]*data-series-kind="column"[^>]*>/g)[0]?.width ?? 0;
      return { together: width * names.length, day: (plot.right - plot.left) / dates.length };
    };
    const daily = columns(
      Array.from({ length: 1000 }, (_, at) => 45292 + at),
      ["East", "West", "North"],
    );
    expect(daily.together).toBeLessThan(daily.day);
    const sparse = columns([45292, 45293, 48945], ["East", "West"]);
    expect(sparse.together).toBeGreaterThan(0.5);
    expect(sparse.together).toBeLessThanOrEqual(1);
  });
});
