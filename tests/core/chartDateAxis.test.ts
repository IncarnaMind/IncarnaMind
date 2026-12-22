/**
 * What a `c:dateAx` names its points (#4908): month, quarter and year ends, numbers that aren't
 * dates, and rows without a date, on slides and sheets, against what the category axis drew before
 * time axes were read; and the text of a slide's chart for search, the AI and stored Citations.
 */
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { type Core, DATABASE_FILE, type Document } from "../../src/core";
import { extractPptx } from "../../src/core/documents/formats/pptx";
import { openDatabase } from "../../src/core/storage";
import {
  buildSlideBytes,
  buildWorkbookBytes,
  chartSvg,
  chartTitleXml,
  numCache,
  sheetChart,
  slideChart,
  strCache,
} from "../helpers/charts";
import { checkedResult, citationOf } from "../helpers/citations";
import { createTempDataFolder, startCore } from "../helpers/core";
import {
  addAndProcess,
  createSourceFolder,
  waitForProcessing,
  writeSourceFile,
} from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { writeMind } from "../helpers/minds";

type Category = number | string | null;

interface DateChart {
  categories: readonly Category[];
  values?: readonly (number | null)[];
  /** The date cells' number format. */
  format: string;
  kind?: "column" | "line";
  /** The axis' own number format, when it isn't its cells'. */
  axisFormat?: string;
  /** Its base and major units, and its limits. */
  axis?: string;
  scaling?: string;
}

const chartSpace = (plot: string) =>
  `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart>${chartTitleXml("Readings")}<c:plotArea>${plot}</c:plotArea></c:chart></c:chartSpace>`;

function dateChart(input: DateChart): { slide: Uint8Array; sheet: Uint8Array } {
  const { categories, format, kind = "column", axis = "", scaling = "" } = input;
  const values = input.values ?? categories.map((_, at) => (at + 1) * 10);
  const last = categories.length + 1;
  const cache = (items: readonly Category[], code: string) =>
    `<c:numCache><c:formatCode>${code}</c:formatCode><c:ptCount val="${items.length}"/>${items
      .map((item, at) => (item === null ? "" : `<c:pt idx="${at}"><c:v>${item}</c:v></c:pt>`))
      .join("")}</c:numCache>`;
  const series = `<c:ser><c:idx val="0"/><c:tx><c:strRef><c:f>Data!$B$1</c:f>${strCache(["Level"])}</c:strRef></c:tx><c:cat><c:numRef><c:f>Data!$A$2:$A$${last}</c:f>${cache(categories, format)}</c:numRef></c:cat><c:val><c:numRef><c:f>Data!$B$2:$B$${last}</c:f>${cache(values, "General")}</c:numRef></c:val></c:ser><c:axId val="10"/><c:axId val="20"/>`;
  const group =
    kind === "column"
      ? `<c:barChart><c:barDir val="col"/><c:grouping val="clustered"/>${series}</c:barChart>`
      : `<c:lineChart><c:grouping val="standard"/>${series}</c:lineChart>`;
  const xml = chartSpace(
    `${group}<c:dateAx><c:axId val="10"/><c:scaling>${scaling}</c:scaling><c:numFmt formatCode="${input.axisFormat ?? format}" sourceLinked="${input.axisFormat ? 0 : 1}"/>${axis}</c:dateAx><c:valAx><c:axId val="20"/></c:valAx>`,
  );
  const cell = (ref: string, value: Category, style = "") =>
    value === null
      ? ""
      : typeof value === "number"
        ? `<c r="${ref}"${style}><v>${value}</v></c>`
        : `<c r="${ref}" t="inlineStr"><is><t>${value}</t></is></c>`;
  const rows = categories
    .map(
      (category, at) =>
        `<row r="${at + 2}">${cell(`A${at + 2}`, category, ' s="1"')}${cell(`B${at + 2}`, values[at] ?? null)}</row>`,
    )
    .join("");
  return {
    slide: buildSlideBytes(xml),
    sheet: buildWorkbookBytes(
      `<sheetData><row r="1">${cell("A1", "Date")}${cell("B1", "Level")}</row>${rows}</sheetData>`,
      xml,
      false,
      format,
    ),
  };
}

/** The axis labels and the middles of the columns or dots, left to right. */
function marks(svg: string): { labels: { x: number; text: string }[]; middles: number[] } {
  const labels = [
    ...svg.matchAll(/<text x="([\d.]+)" y="[\d.]+" text-anchor="middle"[^>]*>([^<]*)<\/text>/g),
  ]
    .map((match) => ({ x: Number(match[1]), text: match[2] ?? "" }))
    .filter((label) => label.text !== "Readings");
  const middles = [
    ...[
      ...svg.matchAll(/<rect x="([\d.]+)" y="[\d.]+" width="([\d.]+)"[^>]*data-series-kind/g),
    ].map((match) => Number(match[1]) + Number(match[2]) / 2),
    ...[...svg.matchAll(/<circle cx="([\d.]+)"/g)].map((match) => Number(match[1])),
  ].sort((a, b) => a - b);
  return { labels, middles };
}

/** Each column's or dot's middle with the axis label closest to it, left to right. */
function named(svg: string): { label: string; off: number }[] {
  const { labels, middles } = marks(svg);
  return middles.map((middle) => {
    const near = labels.reduce((a, b) => (Math.abs(b.x - middle) < Math.abs(a.x - middle) ? b : a));
    return { label: near.text, off: Math.abs(near.x - middle) };
  });
}

async function drawn(chart: DateChart) {
  const { slide, sheet } = dateChart(chart);
  return { slide: chartSvg(await slideChart(slide)), sheet: chartSvg(await sheetChart(sheet)) };
}

/** Every point under its own label, on the slide and on the sheet. */
async function expectNamed(chart: DateChart, labels: readonly string[]): Promise<void> {
  const svgs = await drawn(chart);
  for (const svg of [svgs.slide, svgs.sheet]) {
    const points = named(svg);
    expect(points.map((point) => point.label)).toEqual(labels);
    // The last label of a line may move in from the edge, less than half its width.
    for (const { off } of points) expect(off).toBeLessThan(chart.kind === "line" ? 14 : 1);
  }
}

const MONTHS = '<c:baseTimeUnit val="months"/>';
const YEARS = '<c:baseTimeUnit val="years"/>';
const major = (step: number, unit: string) =>
  `<c:majorUnit val="${step}"/><c:majorTimeUnit val="${unit}"/>`;

const MONTH_ENDS = [45322, 45351, 45382, 45412, 45443, 45473]; // 31 January to 30 June 2024
const MONTH_NAMES = ["Jan-24", "Feb-24", "Mar-24", "Apr-24", "May-24", "Jun-24"];

describe("a time axis names each point as its cell does (#4908)", () => {
  // protects=a column at a month's, quarter's or year's end has that period's name under it; fails_when=the label under 31 January is Feb-24, or the year end of 2021 reads 2022
  test.each<[string, DateChart, string[]]>([
    ["month ends", { categories: MONTH_ENDS, format: "mmm-yy", axis: MONTHS }, MONTH_NAMES],
    ["month ends counted in days", { categories: MONTH_ENDS, format: "mmm-yy" }, MONTH_NAMES],
    [
      "month ends in a line",
      { categories: MONTH_ENDS, format: "mmm-yy", axis: MONTHS, kind: "line" },
      MONTH_NAMES,
    ],
    [
      "quarter ends",
      { categories: [45382, 45473, 45565, 45657], format: "mmm-yy", axis: MONTHS },
      ["Mar-24", "Jun-24", "Sep-24", "Dec-24"],
    ],
    [
      "year ends",
      { categories: [44561, 44926, 45291, 45657], format: "yyyy", axis: YEARS },
      ["2021", "2022", "2023", "2024"],
    ],
    [
      "year ends counted in days",
      { categories: [44561, 44926, 45291, 45657], format: "yyyy" },
      ["2021", "2022", "2023", "2024"],
    ],
    [
      "the last working day of each month",
      { categories: [45322, 45351, 45380, 45412], format: "mmm-yy", axis: MONTHS },
      ["Jan-24", "Feb-24", "Mar-24", "Apr-24"],
    ],
    [
      "month ends with their day written",
      { categories: MONTH_ENDS.slice(0, 3), format: "yyyy-mm-dd", axis: MONTHS },
      ["2024-01-31", "2024-02-29", "2024-03-31"],
    ],
    [
      "last working days counted in days",
      { categories: [45322, 45351, 45380, 45412], format: "d-mmm" },
      ["31-Jan", "29-Feb", "29-Mar", "30-Apr"],
    ],
    [
      "month ends counted in days, the last on 28 June",
      { categories: [...MONTH_ENDS.slice(0, 5), 45471], format: "d-mmm" },
      ["31-Jan", "29-Feb", "31-Mar", "30-Apr", "31-May", "28-Jun"],
    ],
    [
      "three times within a day",
      { categories: [45292.25, 45292.5, 45292.75], format: "h:mm" },
      ["6:00", "12:00", "18:00"],
    ],
  ])("%s", (_, chart, labels) => expectNamed(chart, labels));

  // protects=weekly and fortnightly points are named by their own dates, however long the chart; fails_when=10 weekly columns read only "1-Feb" and "1-Mar", or a label stands between two columns
  test.each([
    { count: 4, apart: 7, column: 1, line: 1 },
    { count: 8, apart: 7, column: 1, line: 1 },
    { count: 10, apart: 7, column: 1, line: 1 },
    { count: 13, apart: 7, column: 2, line: 1 },
    { count: 26, apart: 7, column: 3, line: 2 },
    { count: 40, apart: 7, column: 4, line: 4 },
    { count: 8, apart: 14, column: 1, line: 1 },
    { count: 10, apart: 14, column: 1, line: 1 },
    { count: 13, apart: 28, column: 2, line: 1 },
  ])(
    "$count points $apart days apart: columns name one in $column, a line one in $line",
    async (chart) => {
      const { count, apart } = chart;
      const categories = Array.from({ length: count }, (_, at) => 45292 + at * apart);
      const dayOf = (serial: number) => {
        const day = new Date(Date.UTC(1899, 11, 30) + serial * 86_400_000);
        return `${day.getUTCDate()}-${day.toLocaleString("en-US", { month: "short", timeZone: "UTC" })}`;
      };
      for (const kind of ["column", "line"] as const) {
        const svgs = await drawn({ categories, format: "d-mmm", kind });
        const wanted = categories.flatMap((date, at) =>
          at % chart[kind] === 0 ? [{ at, date }] : [],
        );
        for (const svg of [svgs.slide, svgs.sheet]) {
          const { labels, middles } = marks(svg);
          expect(labels.map((label) => label.text)).toEqual(wanted.map(({ date }) => dayOf(date)));
          labels.forEach((label, index) => {
            const point = middles[wanted[index]?.at ?? -1] ?? Number.NaN;
            expect(Math.abs(label.x - point)).toBeLessThan(kind === "line" ? 14 : 1);
          });
        }
      }
    },
  );

  // protects=the file's own step of a month from a month's end names every month, its last day; fails_when=adding a month to 31 January gives 2 March and February is skipped
  test.each<[string, string, number[], string[]]>([
    [
      "one month from 31 January",
      major(1, "months"),
      MONTH_ENDS.slice(0, 4),
      ["2024-01-31", "2024-02-29", "2024-03-31", "2024-04-30"],
    ],
    [
      "one month from 29 February",
      major(1, "months"),
      [45351, 45382, 45412],
      ["2024-02-29", "2024-03-31", "2024-04-30"],
    ],
    [
      "one month from 31 March",
      major(1, "months"),
      [45382, 45412, 45443],
      ["2024-03-31", "2024-04-30", "2024-05-31"],
    ],
    [
      "three months from 31 March",
      major(3, "months"),
      [45382, 45473, 45565],
      ["2024-03-31", "2024-06-30", "2024-09-30"],
    ],
    [
      "one year from 29 February",
      major(1, "years"),
      [45351, 45716, 46081],
      ["2024-02-29", "2025-02-28", "2026-02-28"],
    ],
  ])("steps of %s", async (_, axis, categories, labels) => {
    await expectNamed({ categories, format: "yyyy-mm-dd", axis }, labels);
  });

  // protects=a month's column stands whole inside the axis' own limits; fails_when=the column at the axis' first month is cut in half
  test("the axis' own limits keep the first and last month's columns whole", async () => {
    const chart = { categories: MONTH_ENDS, format: "mmm-yy", axis: MONTHS };
    const free = await drawn(chart);
    const limited = await drawn({
      ...chart,
      scaling: '<c:max val="45473"/><c:min val="45292"/>',
    });
    expect(limited).toEqual(free);
  });

  // protects=a step no axis can be named by, as a damaged file or another program may write, leaves the axis named as if the file gave none; fails_when=the window hangs, or no point is named
  test.each(["days", "months", "years"])(
    "a step in %s too small or too large to use",
    async (unit) => {
      const charts = [
        { categories: MONTH_ENDS },
        { categories: [45292, 45293, 45294] },
        { categories: [45322] },
        { categories: [45322, 45322, 45322] },
      ].flatMap((dates) =>
        (["column", "line"] as const).map((kind) => ({ ...dates, kind, format: "yyyy-mm-dd" })),
      );
      for (const chart of charts) {
        const own = await drawn(chart);
        for (const step of [1e-300, 1e-20, Number.MAX_VALUE]) {
          const svgs = await drawn({ ...chart, axis: major(step, unit) });
          for (const each of ["slide", "sheet"] as const) {
            const labels = marks(svgs[each]).labels.map((label) => label.text);
            expect(labels).toEqual(marks(own[each]).labels.map((label) => label.text));
          }
        }
      }
    },
  );

  // protects=years and other plain numbers on a c:dateAx read as written; fails_when=2018 is drawn as 10 July 1905
  test("numbers whose format isn't a date's stay numbers", async () => {
    const years = { categories: [2018, 2020, 2021, 2024], format: "General" };
    for (const kind of ["column", "line"] as const) {
      await expectNamed({ ...years, kind }, ["2018", "2020", "2021", "2024"]);
    }
    await expectNamed({ ...years, format: "0" }, ["2018", "2020", "2021", "2024"]);
    const { units } = await extractPptx(dateChart(years).slide);
    expect(units[0]?.text).toContain("2018: 10, 2020: 20, 2021: 30, 2024: 40");
  });

  // protects=a date is told by its number format, not its size: early dates and an axis that formats plain cells as dates; fails_when=a small serial is taken for a plain number
  test("small serials with a date's format, and plain cells on an axis with one, are dates", async () => {
    await expectNamed({ categories: [2018, 2020, 2021], format: "yyyy-mm-dd" }, [
      "1905-07-10",
      "1905-07-12",
      "1905-07-13",
    ]);
    const plain = { categories: [45292, 45293, 45294], format: "General" };
    await expectNamed(plain, ["45292", "45293", "45294"]);
    await expectNamed({ ...plain, axisFormat: "yyyy-mm-dd" }, [
      "2024-01-01",
      "2024-01-02",
      "2024-01-03",
    ]);
  });

  // protects=no point is left out: with a row whose date is text or empty, every row is drawn in order; fails_when=the "Forecast" column is missing and nothing says so
  test("a row whose date is text or empty keeps the whole chart, in the rows' order", async () => {
    const chart = { format: "mmm-yy", axis: MONTHS };
    const forecast = await drawn({ ...chart, categories: [45292, 45323, "Forecast", 45383] });
    const empty = await drawn({ ...chart, categories: [45292, 45323, null, 45383] });
    expect(named(forecast.sheet).map((point) => point.label)).toEqual([
      "Jan-24",
      "Feb-24",
      "Forecast",
      "Apr-24",
    ]);
    expect(named(forecast.slide).map((point) => point.label)).toEqual([
      "2024-01-01",
      "2024-02-01",
      "Forecast",
      "2024-04-01",
    ]);
    for (const svg of [empty.sheet, empty.slide]) expect(named(svg)).toHaveLength(4);
  });

  // protects=rows kept free at the end of a table don't turn a time axis off; fails_when=a chart over A2:A7 with three filled rows loses its spacing by date
  test("a row with neither a date nor a value is no point", async () => {
    const chart = { categories: [45292, 45293, 45352, null], values: [10, 20, 30, null] };
    const svgs = await drawn({ ...chart, format: "yyyy-mm-dd" });
    for (const svg of [svgs.slide, svgs.sheet]) {
      expect(svg).toContain("data-date-tick");
      expect(named(svg)).toHaveLength(3);
    }
  });
});

const twoLevels = `<c:multiLvlStrRef><c:multiLvlStrCache><c:ptCount val="4"/><c:lvl>${["Q1", "Q2", "Q1", "Q2"].map((name, at) => `<c:pt idx="${at}"><c:v>${name}</c:v></c:pt>`).join("")}</c:lvl><c:lvl><c:pt idx="0"><c:v>FY2023</c:v></c:pt><c:pt idx="2"><c:v>FY2024</c:v></c:pt></c:lvl></c:multiLvlStrCache></c:multiLvlStrRef>`;
const levelledSeries = (name: string, categories: string, values: readonly number[]) =>
  `<c:ser><c:tx><c:strRef>${strCache([name])}</c:strRef></c:tx><c:cat>${categories}</c:cat><c:val><c:numRef>${numCache(values)}</c:numRef></c:val></c:ser>`;
const twoLevelDeck = buildSlideBytes(
  chartSpace(
    `<c:barChart><c:barDir val="col"/>${levelledSeries("Revenue", twoLevels, [41, 44, 47, 52])}${levelledSeries("Costs", twoLevels, [31, 33, 36, 38])}</c:barChart><c:catAx>${chartTitleXml("Quarter of the financial year")}</c:catAx><c:valAx>${chartTitleXml("USD millions")}</c:valAx>`,
  ),
);

/** Changes a closed data folder as an earlier version of the app left it. */
const changesTo =
  (dataDir: string) =>
  (sql: string, ...values: string[]) => {
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    db.run(sql, values);
    db.close();
  };

const seriesXml = (name: string, categories: string, values: string) =>
  `<c:ser><c:tx><c:v>${name}</c:v></c:tx><c:cat>${categories}</c:cat><c:val>${values}</c:val></c:ser>`;

describe("a slide chart's text for search and the AI (#4908)", () => {
  // protects=plain numbers of a group on an axis of its own stay numbers beside a group over dates; fails_when=2018 reads as 10 July 1905
  test("each group reads its categories by its own axis", async () => {
    const xml = chartSpace(
      `<c:lineChart>${seriesXml("Level", `<c:numRef>${numCache([45322, 45351], "General")}</c:numRef>`, `<c:numRef>${numCache([10, 20])}</c:numRef>`)}<c:axId val="1"/><c:axId val="2"/></c:lineChart><c:barChart><c:barDir val="col"/>${seriesXml("Staff", `<c:numRef>${numCache([2018, 2019], "General")}</c:numRef>`, `<c:numRef>${numCache([3, 4])}</c:numRef>`)}<c:axId val="3"/><c:axId val="4"/></c:barChart><c:dateAx><c:axId val="1"/><c:numFmt formatCode="mmm-yy" sourceLinked="0"/></c:dateAx><c:valAx><c:axId val="2"/></c:valAx><c:catAx><c:axId val="3"/></c:catAx><c:valAx><c:axId val="4"/></c:valAx>`,
    );
    const { units } = await extractPptx(buildSlideBytes(xml));
    expect(units[0]?.text).toContain("Level\n2024-01-31: 10, 2024-02-29: 20");
    expect(units[0]?.text).toContain("Staff\n2018: 3, 2019: 4");
    expect(chartSvg(await slideChart(buildSlideBytes(xml)))).not.toContain("1905");
  });

  // protects=a category the chart saves no value for can be found; fails_when="Budget" is missing from the slide's text
  test("keeps a category without a value", async () => {
    const xml = chartSpace(
      `<c:barChart>${seriesXml("Spend", `<c:strRef>${strCache(["Actual", "Budget"])}</c:strRef>`, `<c:numRef>${numCache([10])}</c:numRef>`)}</c:barChart>`,
    );
    const { units } = await extractPptx(buildSlideBytes(xml));
    expect(units[0]?.text).toContain("Actual: 10, Budget: ");
  });

  // protects=the text says what the axes measure and which year a quarter is of; fails_when="USD millions" or "FY2023" can't be found
  test("keeps the axis titles and the outer level of two-level categories", async () => {
    const { units } = await extractPptx(twoLevelDeck);
    expect(units[0]?.text).toContain(
      [
        "Readings",
        "Quarter of the financial year",
        "USD millions",
        "Revenue",
        "Q1: 41, Q2: 44, Q1: 47, Q2: 52",
        "FY2023: Q1, Q2; FY2024: Q1, Q2",
        "Costs",
        "Q1: 31, Q2: 33, Q1: 36, Q2: 38",
      ].join("\n"),
    );
  });

  // protects=a Citation of a chart's words made before this version finds them once decks are read again, also of a date's number, which now reads as a date; fails_when=its quote is no longer on the slide
  test("a Citation made from the text as it was is found after the decks are read again", async () => {
    const dataDir = await createTempDataFolder();
    const sources = await createSourceFolder();
    const first = startCore(dataDir);
    const dates = dateChart({ categories: [45322, 45351], format: "mmm-yy", axis: MONTHS }).slide;
    const [levels, cited, free] = (await addAndProcess(first, [
      await writeSourceFile(sources, "Levels.pptx", twoLevelDeck),
      await writeSourceFile(sources, "Cited months.pptx", dates),
      await writeSourceFile(sources, "Free months.pptx", new Uint8Array([...dates, 0])),
    ])) as [Document, Document, Document];
    first.close();

    const monthsBefore = "Readings\nLevel\n45322: 10, 45351: 20";
    const before: Record<string, string> = {
      [levels.id]:
        "Readings\nQuarter of the financial year\nUSD millions\nRevenue\nQ1: 41, Q2: 44, Q1: 47, Q2: 52, FY2023: , FY2024: \nCosts\nQ1: 31, Q2: 33, Q1: 36, Q2: 38, FY2023: , FY2024: ",
      [cited.id]: monthsBefore,
      [free.id]: monthsBefore,
    };
    const change = changesTo(dataDir);
    for (const [id, text] of Object.entries(before)) {
      change("UPDATE document_pages SET text = ? WHERE document_id = ?", text, id);
      change("UPDATE passages SET text = ? WHERE document_id = ?", text, id);
    }

    const second = startCore(dataDir);
    const mind = await second.createMind({ title: "Levels by month" });
    const client = await connectToMind(second, mind.id);
    writeMind(client, [
      {
        type: "paragraph",
        content: [
          { type: "text", text: "It doubled" },
          await citationOf(second, cited, "45322: 10, 45351: 20"),
        ],
      },
    ]);
    await client.settled();
    second.close();
    change("UPDATE documents SET processing_version = 37");

    const third = startCore(dataDir);
    await waitForProcessing(third, [levels.id, cited.id, free.id]);
    const textOf = async (document: Document) =>
      (await third.readDocumentText(document.id)).pages[0]?.text;
    expect(await textOf(levels)).toContain("FY2023: Q1, Q2; FY2024: Q1, Q2");
    expect(await textOf(free)).toContain("2024-01-31: 10, 2024-02-29: 20");
    expect(await textOf(cited)).toBe(monthsBefore);
    const check = async (document: Document, quote: string) =>
      checkedResult(
        await third.recheckCitation({
          documentId: document.id,
          quote,
          pageFrom: 1,
          pageTo: 1,
          mindId: null,
        }),
      ).check;
    expect(await check(cited, "45322: 10, 45351: 20")).toBe("found");
    expect(await check(levels, "USD millions")).toBe("found");
    expect(await check(levels, "Q1: 41, Q2: 44, Q1: 47, Q2: 52")).toBe("found");
    expect(await check(levels, "Costs Q1: 31, Q2: 33")).toBe("found");
    third.close();
  });

  // protects=a Citation quoting a deck's earlier text is found when that version of the file comes back after another was read; fails_when=the version is stored as it reads now, or its search text and its slide's differ
  test("a Citation of an earlier version is found when that version of the deck comes back", async () => {
    const dataDir = await createTempDataFolder();
    const sources = await createSourceFolder();
    const deck = (months: number[]) =>
      dateChart({ categories: months, format: "mmm-yy", axis: MONTHS }).slide;
    const [january, march] = [deck([45322, 45351]), deck([45382, 45412])];
    const first = startCore(dataDir);
    const file = await writeSourceFile(sources, "Months.pptx", january);
    const [months] = (await addAndProcess(first, [file])) as [Document];
    first.close();

    const before = "Readings\nLevel\n45322: 10, 45351: 20";
    const change = changesTo(dataDir);
    change("UPDATE document_pages SET text = ?", before);
    change("UPDATE passages SET text = ?", before);

    const second = startCore(dataDir);
    const mind = await second.createMind({ title: "Levels by month" });
    const client = await connectToMind(second, mind.id);
    const quote = "45322: 10, 45351: 20";
    writeMind(client, [{ type: "paragraph", content: [await citationOf(second, months, quote)] }]);
    await client.settled();
    const textOf = async (core: Core) => (await core.readDocumentText(months.id)).pages[0]?.text;
    const readAgain = async (bytes: Uint8Array) => {
      await writeSourceFile(sources, "Months.pptx", bytes);
      await second.reconcileDocuments();
      await waitForProcessing(second, [months.id]);
    };
    await readAgain(march);
    expect(await textOf(second)).toContain("2024-03-31: 10, 2024-04-30: 20");
    expect(await second.searchPassages("45322")).toHaveLength(0);

    await readAgain(january);
    const expectKept = async (core: Core) => {
      expect(await textOf(core)).toBe(before);
      expect((await core.searchPassages("45322"))[0]?.documentId).toBe(months.id);
      expect(await core.searchPassages("Readings")).toHaveLength(1);
      const recheck = await core.recheckCitation({
        documentId: months.id,
        quote,
        pageFrom: 1,
        pageTo: 1,
        mindId: null,
      });
      expect(checkedResult(recheck).check).toBe("found");
    };
    await expectKept(second);
    second.close();

    change("UPDATE documents SET processing_version = 37");
    const third = startCore(dataDir);
    await waitForProcessing(third, [months.id]);
    await expectKept(third);
    third.close();
  });
});
