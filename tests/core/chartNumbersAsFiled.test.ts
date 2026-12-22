/**
 * A chart never writes a number or date that stands in neither its file nor its cells (#4925):
 * value and percentage run together, a label rounded away from its gridline, a year read as a day.
 * Each case is drawn from a slide and from a sheet, at three sizes.
 */
import { describe, expect, test } from "vitest";
import type { ChartData } from "../../src/core/documents/formats/officeChart";
import {
  buildSlideBytes,
  buildWorkbookBytes,
  chartSvg,
  numCache,
  sheetChart,
  slideChart,
  strCache,
} from "../helpers/charts";

type Values = readonly number[];
type Names = readonly (string | number)[];

const SIZES = [
  [300, 200],
  [640, 360],
  [1100, 500],
] as const;

const isNumbers = (names: Names): names is Values =>
  names.every((each) => typeof each === "number");

function seriesXml(at: number, names: Names, values: Values, labels = "", format?: string) {
  const range = (column: string) => `<c:f>Data!$${column}$1:$${column}$${names.length}</c:f>`;
  const cat = isNumbers(names)
    ? `<c:numRef>${range("A")}${numCache(names, format)}</c:numRef>`
    : `<c:strRef>${range("A")}${strCache(names.map(String))}</c:strRef>`;
  return `<c:ser><c:idx val="${at}"/>${labels}<c:cat>${cat}</c:cat><c:val><c:numRef>${range("BC"[at] ?? "B")}${numCache(values)}</c:numRef></c:val></c:ser>`;
}

const chartXml = (plot: string) =>
  `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:autoTitleDeleted val="1"/><c:plotArea>${plot}</c:plotArea></c:chart></c:chartSpace>`;

function sheetXml(names: Names, values: Values, dated = false) {
  const rows = names.map((name, at) => {
    const row = at + 1;
    const cell =
      typeof name === "number"
        ? `<c r="A${row}" s="${dated ? 1 : 0}"><v>${name}</v></c>`
        : `<c r="A${row}" t="inlineStr"><is><t>${name}</t></is></c>`;
    return `<row r="${row}">${cell}<c r="B${row}"><v>${values[at]}</v></c></row>`;
  });
  return `<sheetData>${rows.join("")}</sheetData>`;
}

const PIE = { names: ["North", "South", "East"], values: [1, 2, 3] };

async function pies(group: string, own = ""): Promise<ChartData[]> {
  const xml = chartXml(
    `<c:pieChart>${seriesXml(0, PIE.names, PIE.values, own)}${group}</c:pieChart>`,
  );
  return [
    await slideChart(buildSlideBytes(xml)),
    await sheetChart(buildWorkbookBytes(sheetXml(PIE.names, PIE.values), xml)),
  ];
}

/** A chart's slice labels, a line break in one of them as "\n". */
const sliceLabels = (chart: ChartData, [width, height]: readonly [number, number] = SIZES[1]) =>
  [
    ...chartSvg({ ...chart, legend: null }, width, height).matchAll(/<text[^>]*>(.*?)<\/text>/gs),
  ].map((match) => (match[1] ?? "").replace(/<[^>]*>/g, ""));

const bothOn = (separator = "", value = "1") =>
  `<c:dLbls><c:showVal val="${value}"/><c:showPercent val="${value}"/>${separator}</c:dLbls>`;

describe("a slice's value and percentage", () => {
  const apart = (separator: string) => [`1${separator}17%`, `2${separator}33%`, `3${separator}50%`];

  test.each([
    ["a line break", "<c:separator>\n</c:separator>", "\n"],
    ["a Windows line break", "<c:separator>\r\n</c:separator>", "\n"],
    ["an escaped line break", "<c:separator>&#10;</c:separator>", "\n"],
    ["a line break after a mark", "<c:separator>;\n</c:separator>", ";\n"],
    ["nothing", "<c:separator/>", ", "],
    ["an empty text", "<c:separator></c:separator>", ", "],
    ["a space", "<c:separator> </c:separator>", " "],
    ["a kept space", '<c:separator xml:space="preserve"> </c:separator>', " "],
    ["a tab", "<c:separator>\t</c:separator>", "\t"],
    ["an escaped tab", "<c:separator>&#9;</c:separator>", "\t"],
    ["a comment alone", "<c:separator><!-- none --></c:separator>", ", "],
    ["a sign with no width", "<c:separator>\u200b</c:separator>", ", "],
    ["no separator at all", "", ", "],
    ["a mark", "<c:separator>; </c:separator>", "; "],
  ])("never run together with %s between them", async (_, separator, drawn) => {
    for (const chart of [
      ...(await pies(bothOn(separator))),
      ...(await pies("", bothOn(separator))),
    ]) {
      for (const size of SIZES) expect(sliceLabels(chart, size)).toEqual(apart(drawn));
    }
  });

  test("stand on two lines, one above the other, for a line break", async () => {
    for (const chart of await pies(bothOn("<c:separator>\n</c:separator>"))) {
      const lines = [...chartSvg(chart).matchAll(/<tspan x="([^"]+)" dy="([^"]+)">([^<]+)</g)];
      expect(lines.map((line) => line[3])).toEqual(["1", "17%", "2", "33%", "3", "50%"]);
      for (const at of [0, 2, 4]) {
        expect(lines[at + 1]?.[1]).toBe(lines[at]?.[1]);
        expect(Number(lines[at]?.[2])).toBeLessThan(0);
        expect(Number(lines[at + 1]?.[2])).toBeGreaterThan(12);
      }
    }
  });

  test.each(["junk", "", "yes", "0", "false"])(
    "aren't drawn where the file says %j",
    async (value) => {
      for (const chart of await pies(bothOn("", value))) expect(sliceLabels(chart)).toEqual([]);
    },
  );

  test("follow a point's own percentage format", async () => {
    const own = `<c:dLbls><c:dLbl><c:idx val="0"/><c:numFmt formatCode="0.00%" sourceLinked="0"/></c:dLbl><c:numFmt formatCode="0.0%" sourceLinked="0"/><c:showPercent val="1"/></c:dLbls>`;
    for (const chart of await pies("", own)) {
      expect(sliceLabels(chart)).toEqual(["16.67%", "33.3%", "50.0%"]);
    }
  });

  test("are drawn for a doughnut that labels only its second ring", async () => {
    const xml = chartXml(
      `<c:doughnutChart>${seriesXml(0, PIE.names, PIE.values)}${seriesXml(1, PIE.names, [3, 2, 1], '<c:dLbls><c:showPercent val="1"/></c:dLbls>')}</c:doughnutChart>`,
    );
    expect(sliceLabels(await slideChart(buildSlideBytes(xml)))).toEqual(["17%", "33%", "50%"]);
  });
});

const upTo = (last: number, step: number, write: (value: number) => string = String) =>
  Array.from({ length: Math.round(last / step) + 1 }, (_, at) => write(at * step));

describe("a value axis with the file's own step", () => {
  const axisLabels = (chart: ChartData, [width, height]: readonly [number, number]) =>
    [...chartSvg(chart, width, height).matchAll(/<text[^>]*data-axis="primary">([^<]*)</g)].map(
      (match) => match[1]?.trim(),
    );

  interface StepCase {
    what: string;
    values: Values;
    step: number;
    format: string;
    min?: number;
    main: string[];
    drawn: string[][];
  }

  // Main leaves the file's step out: `main` is what it draws at all three sizes.
  test.each<StepCase>([
    {
      what: "0.5 in whole numbers",
      ...{ values: [4, 10], step: 0.5, format: "0", main: upTo(10, 2) },
      drawn: [upTo(10, 2), upTo(10, 1), upTo(10, 1)],
    },
    {
      what: "0.25 to one place",
      ...{ values: [2, 5], step: 0.25, format: "0.0", main: upTo(5, 1, (v) => v.toFixed(1)) },
      drawn: [1, 0.5, 0.5].map((step) => upTo(5, step, (v) => v.toFixed(1))),
    },
    {
      what: "1.5 in whole numbers",
      ...{ values: [9, 30], step: 1.5, format: "0", main: upTo(30, 10) },
      drawn: [upTo(30, 6), upTo(30, 3), upTo(30, 3)],
    },
    {
      what: "2.5 in whole numbers",
      ...{ values: [7, 12], step: 2.5, format: "0", main: upTo(15, 5) },
      drawn: [upTo(10, 5), upTo(10, 5), upTo(10, 5)],
    },
    {
      what: "1,500 to one digit",
      ...{ values: [1200, 9000], step: 1500, format: "0E+00" },
      main: ["0E+00", "2E+03", "4E+03", "6E+03", "8E+03", "1E+04"],
      drawn: Array(3).fill(["0E+00", "3E+03", "6E+03", "9E+03"]),
    },
    {
      what: "a quarter in halves",
      ...{ values: [1, 2], step: 0.25, format: "# ?/2" },
      main: ["0/2", "1/2", "1", "1 1/2", "2"],
      drawn: Array(3).fill(["0/2", "1/2", "1", "1 1/2", "2"]),
    },
    {
      what: "2.5 from a minimum of 0.5, which no multiple writes",
      ...{ values: [7, 12], step: 2.5, format: "0", min: 0.5, main: ["1", "6", "11", "16"] },
      drawn: Array(3).fill(["1", "6", "11", "16"]),
    },
    {
      what: "1 over a hundred",
      ...{ values: [3, 100], step: 1, format: "0", main: upTo(100, 20) },
      drawn: [upTo(100, 20), upTo(100, 10), upTo(100, 5)],
    },
    {
      what: "a ten-millionth in whole numbers",
      ...{ values: [4e-7, 1e-6], step: 1e-7, format: "0", main: ["0", "1"] },
      drawn: Array(3).fill(["0", "1"]),
    },
    {
      what: "5,000 over ten",
      ...{ values: [4, 10], step: 5000, format: "0", main: upTo(10, 2) },
      drawn: Array(3).fill(upTo(10, 2)),
    },
    {
      what: "20 over ten",
      ...{ values: [4, 10], step: 20, format: "0", main: upTo(10, 2) },
      drawn: Array(3).fill(["0", "20"]),
    },
  ])(
    "writes every gridline's own value: $what",
    async ({ values, step, format, min, main, drawn }) => {
      const names = ["North", "South"];
      const xml = (unit: string) =>
        chartXml(
          `<c:barChart><c:barDir val="col"/>${seriesXml(0, names, values)}<c:axId val="1"/><c:axId val="2"/></c:barChart><c:catAx><c:axId val="1"/></c:catAx><c:valAx><c:axId val="2"/><c:scaling>${min === undefined ? "" : `<c:min val="${min}"/>`}</c:scaling><c:numFmt formatCode="${format}" sourceLinked="0"/>${unit}</c:valAx>`,
        );
      const charts = async (unit: string) => [
        await slideChart(buildSlideBytes(xml(unit))),
        await sheetChart(buildWorkbookBytes(sheetXml(names, values), xml(unit))),
      ];
      for (const chart of await charts(`<c:majorUnit val="${step}"/>`)) {
        expect(SIZES.map((size) => axisLabels(chart, size))).toEqual(drawn);
      }
      for (const chart of await charts("")) {
        for (const size of SIZES) expect(axisLabels(chart, size)).toEqual(main);
      }
    },
  );
});

describe("dates and years on a category axis", () => {
  const days = Array.from({ length: 10 }, (_, at) => 45292 + at);
  const months = [45292, 45323, 45354];
  const alike = (label: string): string[] => Array(10).fill(label);

  test.each<{ what: string; names: Values; cells?: string; axis?: string; drawn: string[] }>([
    { what: "days in month names", names: days, cells: "mmm", drawn: alike("Jan") },
    { what: "days in years", names: days, cells: "yyyy", drawn: alike("2024") },
    { what: "midnights in hours", names: days, cells: "h:mm", drawn: alike("0:00") },
    {
      what: "days the axis writes in month names",
      ...{ names: days, cells: "yyyy-mm-dd", axis: "mmm", drawn: alike("Jan") },
    },
    {
      what: "years as plain numbers",
      ...{ names: [2021, 2022, 2023], axis: "yyyy", drawn: ["2021", "2022", "2023"] },
    },
    {
      what: "years as plain numbers under a whole date",
      ...{ names: [2021, 2022, 2023], axis: "yyyy-mm-dd", drawn: ["2021", "2022", "2023"] },
    },
    {
      what: "days as plain numbers the axis writes as dates",
      ...{ names: months, axis: "yyyy-mm", drawn: ["2024-01", "2024-02", "2024-03"] },
    },
  ])(
    "are written as the cells or the axis write them: $what",
    async ({ names, cells, axis, drawn }) => {
      const values = names.map((_, at) => at + 1);
      const xml = chartXml(
        `<c:lineChart>${seriesXml(0, names, values, "", cells)}<c:axId val="1"/><c:axId val="2"/></c:lineChart><c:catAx><c:axId val="1"/>${axis ? `<c:numFmt formatCode="${axis}" sourceLinked="0"/>` : ""}</c:catAx><c:valAx><c:axId val="2"/><c:delete val="0"/></c:valAx>`,
      );
      const chart = await sheetChart(
        buildWorkbookBytes(sheetXml(names, values, cells !== undefined), xml, false, cells),
      );
      for (const [width, height] of SIZES) {
        const labels = [...chartSvg(chart, width, height).matchAll(/<text([^>]*)>([^<]*)</g)]
          .filter((match) => !match[1]?.includes("data-axis"))
          .map((match) => match[2]);
        if (labels.length === drawn.length) expect(labels).toEqual(drawn);
        else expect([width, ...new Set(labels)]).toEqual([300, ...new Set(drawn)]);
      }
    },
  );
});
