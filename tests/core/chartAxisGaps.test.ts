/**
 * Small gaps in the axes of charts on slides and sheets (#4925): a stacked column group beside a
 * clustered one, a second value axis the file deletes, the file's own step between ticks, and
 * dates in Excel's built-in short date format.
 */
import { describe, expect, test } from "vitest";
import { readChartWithFallback } from "../../src/core/documents/formats/officeChart";
import { readWorkbook } from "../../src/core/documents/formats/xlsx";
import {
  createWorkbookChartResolver,
  workbookColourContext,
} from "../../src/core/documents/formats/xlsxChartSource";
import {
  buildSlideBytes,
  buildWorkbookBytes,
  chartSvg,
  numCache,
  sheetChart,
  slideChart,
  strCache,
  stripClipIds,
} from "../helpers/charts";

const NAMES = ["North", "South", "East"];
const COLUMNS = ["B", "C", "D", "E"];

interface Series {
  values: readonly number[];
  colour: string;
}

/** One chart over a sheet's columns, as a slide and as a workbook hold it. */
function chartFiles(input: {
  series: readonly Series[];
  groups: (ser: (at: number) => string) => string;
  axes?: string;
  valueAxis?: string;
}) {
  const ser = (at: number) => {
    const each = input.series[at];
    if (!each) throw new Error(`No series ${at}.`);
    const last = NAMES.length;
    return `<c:ser><c:idx val="${at}"/><c:tx><c:v>S${at}</c:v></c:tx><c:spPr><a:solidFill xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:srgbClr val="${each.colour}"/></a:solidFill></c:spPr><c:cat><c:strRef><c:f>Data!$A$1:$A$${last}</c:f>${strCache(NAMES)}</c:strRef></c:cat><c:val><c:numRef><c:f>Data!$${COLUMNS[at]}$1:$${COLUMNS[at]}$${last}</c:f>${numCache(each.values)}</c:numRef></c:val></c:ser>`;
  };
  const xml = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:autoTitleDeleted val="1"/><c:plotArea>${input.groups(ser)}<c:catAx><c:axId val="10"/><c:scaling/></c:catAx><c:valAx><c:axId val="20"/><c:scaling/><c:axPos val="l"/>${input.valueAxis ?? ""}</c:valAx>${input.axes ?? ""}</c:plotArea></c:chart></c:chartSpace>`;
  const rows = NAMES.map(
    (name, row) =>
      `<row r="${row + 1}"><c r="A${row + 1}" t="inlineStr"><is><t>${name}</t></is></c>${input.series
        .map((each, at) => `<c r="${COLUMNS[at]}${row + 1}"><v>${each.values[row] ?? ""}</v></c>`)
        .join("")}</row>`,
  ).join("");
  return {
    slide: buildSlideBytes(xml),
    sheet: buildWorkbookBytes(`<sheetData>${rows}</sheetData>`, xml),
  };
}

async function drawn(input: Parameters<typeof chartFiles>[0], height = 320) {
  const { slide, sheet } = chartFiles(input);
  return [
    ["slide", chartSvg(await slideChart(slide), 640, height)],
    ["sheet", chartSvg(await sheetChart(sheet), 640, height)],
  ] as const;
}

const bars = (group: string, series: string, second = false) =>
  `<c:barChart><c:barDir val="col"/><c:grouping val="${group}"/>${series}<c:axId val="${second ? 30 : 10}"/><c:axId val="${second ? 40 : 20}"/></c:barChart>`;
const line = (series: string, second: boolean) =>
  `<c:lineChart><c:grouping val="standard"/>${series}<c:axId val="${second ? 30 : 10}"/><c:axId val="${second ? 40 : 20}"/></c:lineChart>`;
const secondAxes = (deleted: string) =>
  `<c:catAx><c:axId val="30"/><c:scaling/><c:delete val="1"/></c:catAx><c:valAx><c:axId val="40"/><c:scaling/>${deleted}<c:axPos val="r"/></c:valAx>`;

function columnsOf(svg: string, colour: string) {
  return [...svg.matchAll(/<rect ([^>]*)>/g)]
    .map((match) => match[1] ?? "")
    .filter((attrs) => attrs.includes("data-series-kind") && attrs.includes(colour))
    .map((attrs) => {
      const number = (name: string) =>
        Number(new RegExp(` ?\\b${name}="([^"]+)"`).exec(attrs)?.[1]);
      return { x: number("x"), top: number("y"), bottom: number("y") + number("height") };
    });
}

const axisLabels = (svg: string, axis = "primary") =>
  [...svg.matchAll(new RegExp(`<text[^>]*data-axis="${axis}">([^<]*)<`, "g"))].map(
    (match) => match[1],
  );

describe("small gaps in chart axes (#4925)", () => {
  test("a stack beside clustered columns is drawn as one column", async () => {
    const series = [
      { values: [10, 20, 30], colour: "aa0000" },
      { values: [5, 10, 15], colour: "00aa00" },
      { values: [3, 6, 9], colour: "0000aa" },
    ];
    for (const [where, svg] of await drawn({
      series,
      groups: (ser) => bars("clustered", ser(0)) + bars("stacked", ser(1) + ser(2)),
    })) {
      const [alone, lower, upper] = series.map((each) => columnsOf(svg, each.colour));
      expect(alone, where).toHaveLength(3);
      expect(lower, where).toHaveLength(3);
      for (const [at, part] of (lower ?? []).entries()) {
        expect(upper?.[at]?.x, where).toBeCloseTo(part.x, 3);
        expect(upper?.[at]?.bottom, where).toBeCloseTo(part.top, 3);
        expect(alone?.[at]?.x, where).toBeLessThan(part.x);
        expect(alone?.[at]?.bottom, where).toBeCloseTo(part.bottom, 3);
      }
    }
  });

  test("the series of a second axis the file deletes are measured on the first one", async () => {
    const input = (second: boolean, deleted = "") => ({
      series: [
        { values: [100, 200, 300], colour: "aa0000" },
        { values: [40, 80, 60], colour: "00aa00" },
      ],
      groups: (ser: (at: number) => string) => bars("clustered", ser(0)) + line(ser(1), second),
      ...(second && { axes: secondAxes(deleted) }),
    });
    const kept = await drawn(input(true, '<c:delete val="0"/>'));
    const onFirst = await drawn(input(false));
    for (const written of ['<c:delete val="1"/>', "<c:delete/>"]) {
      for (const [at, [where, svg]] of (await drawn(input(true, written))).entries()) {
        expect(axisLabels(svg, "secondary"), where).toEqual([]);
        expect(stripClipIds(svg), where).toBe(stripClipIds(onFirst[at]?.[1] ?? ""));
        expect(axisLabels(kept[at]?.[1] ?? "", "secondary").length, where).toBeGreaterThan(1);
      }
    }
  });

  test("a value axis takes the step the file sets", async () => {
    const input = (valueAxis: string) => ({
      series: [{ values: [12, 47, 88], colour: "aa0000" }],
      groups: (ser: (at: number) => string) => bars("clustered", ser(0)),
      valueAxis,
    });
    for (const [where, svg] of await drawn(input('<c:majorUnit val="25"/>'))) {
      expect(axisLabels(svg), where).toEqual(["0", "25", "50", "75", "100"]);
    }
    for (const [where, svg] of await drawn(input('<c:majorUnit val="0"/>'))) {
      expect(axisLabels(svg), where).toEqual(["0", "20", "40", "60", "80", "100"]);
    }
  });

  test("a step too small for the chart's height names every few steps instead of overlapping", async () => {
    for (const height of [160, 320]) {
      for (const [where, svg] of await drawn(
        {
          series: [{ values: [12, 47, 88], colour: "aa0000" }],
          groups: (ser) => bars("clustered", ser(0)),
          valueAxis: '<c:majorUnit val="1"/>',
        },
        height,
      )) {
        const at = [...svg.matchAll(/<text x="[^"]+" y="([^"]+)"[^>]*data-axis="primary">/g)].map(
          (match) => Number(match[1]),
        );
        const size = Number(/font-size="([^"]+)"[^>]*data-axis="primary"/.exec(svg)?.[1]);
        expect(at.length, where).toBeGreaterThanOrEqual(3);
        for (const [index, y] of at.slice(1).entries()) {
          expect((at[index] ?? 0) - y, `${where} at ${height}`).toBeGreaterThanOrEqual(size);
        }
      }
    }
  });

  test("a step no axis can be read by leaves the axis its own", async () => {
    for (const values of [[12, 47, 88], [40], [40, 40, 40], [0, 0, 0]]) {
      const input = (valueAxis: string) => ({
        series: [{ values, colour: "aa0000" }],
        groups: (ser: (at: number) => string) => bars("clustered", ser(0)),
        valueAxis,
      });
      const own = await drawn(input(""));
      for (const step of [1e-300, 1e-20, Number.MAX_VALUE]) {
        for (const [at, [where, svg]] of (
          await drawn(input(`<c:majorUnit val="${step}"/>`))
        ).entries()) {
          expect(stripClipIds(svg), `${where}, ${step}`).toBe(stripClipIds(own[at]?.[1] ?? ""));
        }
      }
    }
  });

  test("a step that doesn't reach the file's own maximum stops before it", async () => {
    const xml = `<c:majorUnit val="25"/>`;
    const { slide, sheet } = chartFiles({
      series: [{ values: [12, 47, 88], colour: "aa0000" }],
      groups: (ser) => bars("clustered", ser(0)),
      valueAxis: xml,
    });
    for (const chart of [await slideChart(slide), await sheetChart(sheet)]) {
      const limited = { ...chart, valueAxis: { ...chart.valueAxis, min: 0, max: 90 } };
      expect(axisLabels(chartSvg(limited))).toEqual(["0", "25", "50", "75"]);
    }
  });

  test("a date axis writes built-in short dates the way the system does", async () => {
    const days = [45292, 45293, 45294];
    const chartXml = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea>${bars("clustered", `<c:ser><c:idx val="0"/><c:tx><c:v>S</c:v></c:tx><c:cat><c:numRef><c:f>Data!$A$1:$A$3</c:f>${numCache(days, "m/d/yyyy")}</c:numRef></c:cat><c:val><c:numRef><c:f>Data!$B$1:$B$3</c:f>${numCache([1, 2, 3])}</c:numRef></c:val></c:ser>`)}<c:dateAx><c:axId val="10"/><c:scaling/></c:dateAx><c:valAx><c:axId val="20"/></c:valAx></c:plotArea></c:chart></c:chartSpace>`;
    const rows = days
      .map(
        (day, at) =>
          `<row r="${at + 1}"><c r="A${at + 1}" s="1"><v>${day}</v></c><c r="B${at + 1}"><v>${at + 1}</v></c></row>`,
      )
      .join("");
    const labels = async (shortDate: string, dateFormat?: string) => {
      const bytes = buildWorkbookBytes(
        `<sheetData>${rows}</sheetData>`,
        chartXml,
        false,
        dateFormat,
      );
      const workbook = await readWorkbook(bytes, undefined, {});
      const read = readChartWithFallback(chartXml, workbookColourContext(undefined), {
        resolver: createWorkbookChartResolver(workbook, null, undefined, shortDate),
      });
      if (read.kind !== "chart") throw new Error(read.reason);
      return [...chartSvg(read.data).matchAll(/>([^<>]*2024[^<>]*)</g)].map((match) => match[1]);
    };
    expect(await labels("m/d/yyyy")).toEqual(["1/1/2024", "1/2/2024", "1/3/2024"]);
    expect(await labels("dd.mm.yyyy")).toEqual(["01.01.2024", "02.01.2024", "03.01.2024"]);
    expect(await labels("m/d/yyyy", "yyyy-mm-dd")).toEqual([
      "2024-01-01",
      "2024-01-02",
      "2024-01-03",
    ]);
  });
});
