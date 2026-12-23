import { expect, onTestFinished, test } from "vitest";
import * as Y from "yjs";
import { createElement } from "../../src/core/answers/blocks";
import { figuresInMind, figuresInSentence } from "../../src/core/answers/checks/figureOccurrences";
import { textOf } from "../../src/core/answers/checks/readText";
import {
  checkText,
  everySentence,
  figuresByBlock,
  type SelectedSentence,
} from "../../src/core/answers/checks/sentences";
import { CALCULATED_FIGURE_NODE, CHART_NODE } from "../../src/core/api";
import type { NodeJSON } from "../../src/shared/blockJson";
import { calculatedFigureNode } from "../../src/shared/calculatedFigures";
import type { ChartKind, ChartRow, ChartValue } from "../../src/shared/charts";
import { FORMULA_VERSION } from "../../src/shared/formula";

function stored(...nodes: NodeJSON[]) {
  const doc = new Y.Doc();
  onTestFinished(() => doc.destroy());
  const blocks = doc.getXmlFragment("blocks");
  blocks.insert(0, nodes.map(createElement));
  return blocks;
}

function selected(element: Y.XmlElement, from = 0, to = textOf(element).length): SelectedSentence {
  const text = textOf(element);
  const id = element.getAttribute("id");
  if (typeof id !== "string") throw new Error("Missing fixture paragraph id");
  return {
    element,
    blockId: id,
    occurrence: 0,
    from,
    to,
    text: text.slice(from, to),
    context: text,
    cited: [],
    citations: [],
  };
}

const paragraph = (id: string, ...content: NodeJSON[]): NodeJSON => ({
  type: "paragraph",
  attrs: { id },
  content,
});
const text = (value: string): NodeJSON => ({ type: "text", text: value });

test.each([
  ["Revenue £20 versus £20.", [8, 19]],
  ["收入20元，收入20元。", [2, 8]],
] as const)("keeps repeated literal occurrences distinct in %s", (value, starts) => {
  const blocks = stored(paragraph("p1", text(value)));
  const element = blocks.get(0);
  if (!(element instanceof Y.XmlElement)) throw new Error("Missing fixture paragraph");
  const sentence = selected(element);
  const figures = figuresInSentence(sentence);
  expect(figures.map((each) => each.reading.value)).toEqual([20, 20]);
  expect(
    figures.map((each) => (each.locator.kind === "text" ? each.locator.from.offset : -1)),
  ).toEqual(starts);
  expect(new Set(figures.map((each) => each.id)).size).toBe(2);
  expect(figuresInSentence(sentence)).toEqual(figures);
});

test.each([
  ["Revenue fell 12% (Smith Dep. 45:3–12; Ex. 7 at 3).", ["12%"]],
  ["Sales were $5 million (ECF No. 41 at 5; Compl. ¶ 14; PL-000123).", ["$5 million"]],
  ["收入下降 12%（Smith Dep. 45:3–12）。", ["12%"]],
] as const)("a record cite's numbers say where, not how much: %s", (value, shown) => {
  const blocks = stored(paragraph("p1", text(value)));
  const element = blocks.get(0);
  if (!(element instanceof Y.XmlElement)) throw new Error("Missing fixture paragraph");
  expect(figuresInSentence(selected(element)).map((each) => each.reading.chars)).toEqual(shown);
});

const calc = (id: string): NodeJSON =>
  calculatedFigureNode(
    {
      label: "Growth",
      formula: "",
      inputs: [],
      value: 0.25,
      unit: { kind: "percent" },
      approximate: false,
      shown: "25.0%",
      show: { language: "en", as: "percent", decimals: 1, scale: null },
      literals: [],
      engine: FORMULA_VERSION,
      written: null,
      analysis: { analysis: 1, result: "growth" },
    },
    id,
    "run-1",
  );

test("a selected later sentence keeps paragraph coordinates", () => {
  const value = "Before 5. After £20 and £20.";
  const blocks = stored(paragraph("p1", text(value)));
  const element = blocks.get(0);
  if (!(element instanceof Y.XmlElement)) throw new Error("Missing paragraph");
  const figures = figuresInSentence(selected(element, value.indexOf("After")));
  expect(figures.map((each) => each.reading.value)).toEqual([20, 20]);
  expect(figures.map((each) => each.reading.start)).toEqual([
    value.indexOf("£20"),
    value.lastIndexOf("£20"),
  ]);
});

test("shown atom text maps to one place and cannot merge with adjacent digits or atoms", () => {
  const blocks = stored(paragraph("p1", text("Values 1"), calc("f1"), calc("f2"), text(" and 2.")));
  const element = blocks.get(0);
  if (!(element instanceof Y.XmlElement)) throw new Error("Missing paragraph");
  const figures = figuresInSentence(selected(element));
  expect(figures.map((each) => each.reading.value)).toEqual([1, 0.25, 0.25, 2]);
  expect(figures.map((each) => each.id).slice(1, 3)).toEqual(["f1", "f2"]);
  expect(
    figures.slice(1, 3).map((each) => [each.reading.start, each.reading.end, each.reading.chars]),
  ).toEqual([
    [8, 9, "25.0%"],
    [9, 10, "25.0%"],
  ]);
  expect(figures.at(-1)?.reading.start).toBe(15);
});

test("the Mind collector retains leading and atom-only numeric figures", () => {
  expect(
    figuresInMind(
      stored(paragraph("p1", calc("f1"), text(" was reported.")), paragraph("p2", calc("f2"))),
    ).map((each) => each.id),
  ).toEqual(["f1", "f2"]);
});

test("dates, years, heading numbers and nonparagraph content are not amounts", () => {
  const blocks = stored(
    { type: "heading", attrs: { id: "h1", level: 1 }, content: [text("2. Revenue £99")] },
    paragraph("p1", text("1. In 2025, revenue was £20 on 2025-03-01.")),
    paragraph("p2", text("2. 净利润为30元。")),
    { type: "codeBlock", attrs: { id: "code" }, content: [text("amount = 800")] },
  );
  expect(figuresInMind(blocks).map((each) => each.reading.value)).toEqual([20, 30]);
});

test("currency ambiguity stays available rather than being silently settled", () => {
  const figures = figuresInMind(stored(paragraph("p1", text("Revenue was ¥100."))));
  expect(figures).toHaveLength(1);
  expect(figures[0]?.reading.ambiguous.some((each) => each.kind === "currency")).toBe(true);
});

const cell = (id: string, value: string, header = false, spans = {}): NodeJSON => ({
  type: header ? "tableHeader" : "tableCell",
  attrs: { colspan: 1, rowspan: 1, ...spans },
  content: [paragraph(id, text(value))],
});
const row = (...content: NodeJSON[]): NodeJSON => ({ type: "tableRow", content });

test("merged table headers project exact row/column labels and preserve unit ambiguity", () => {
  const blocks = stored({
    type: "table",
    attrs: { id: "t1" },
    content: [
      row(
        cell("h1", "项目", true, { rowspan: 2 }),
        cell("h2", "金额（万元）", true, { colspan: 2 }),
      ),
      row(cell("h3", "2024", true), cell("h4", "2025", true)),
      row(cell("a", "收入"), cell("b", "10"), cell("c", "20")),
      row(cell("d", "合计"), cell("e", "10"), cell("f", "20")),
    ],
  });
  const figures = figuresInMind(blocks);
  expect(figures.map((each) => each.reading.value)).toEqual([10, 20, 10, 20]);
  expect(figures.map((each) => [each.table?.row, each.table?.column])).toEqual([
    [2, 1],
    [2, 2],
    [3, 1],
    [3, 2],
  ]);
  expect(figures[0]?.table).toMatchObject({
    blockId: "t1",
    rowLabel: "收入",
    columnLabel: "金额（万元）\n2024",
    header: false,
  });
  expect(
    figures[0]?.reading.ambiguous.some(
      (each) => each.kind === "scale" && each.readings.some((reading) => reading.scale === 10_000),
    ),
  ).toBe(true);
});

test("a first column that numbers its rows or is headed by a period is no row label", () => {
  const numbered = figuresInMind(
    stored({
      type: "table",
      attrs: { id: "t1" },
      content: [
        row(cell("h1", "序号", true), cell("h2", "项目", true), cell("h3", "2025年", true)),
        row(cell("a", "1"), cell("b", "收入"), cell("c", "120")),
      ],
    }),
  );
  const revenue = numbered.find((each) => each.reading.value === 120);
  expect(revenue?.table).toMatchObject({ rowLabel: "收入", columnLabel: "2025年" });
  expect(revenue?.label).toBe("收入 · 2025年");

  const periods = figuresInMind(
    stored({
      type: "table",
      attrs: { id: "t2" },
      content: [
        row(cell("h4", "2024年", true), cell("h5", "2025年", true)),
        row(cell("d", "999"), cell("e", "120")),
      ],
    }),
  );
  expect(periods.map((each) => each.label)).toEqual(["2024年", "2025年"]);
});

test("a row whose only cells are a number and a figure takes no name from a value", () => {
  const numbered = figuresInMind(
    stored({
      type: "table",
      attrs: { id: "t1" },
      content: [
        row(cell("h1", "序号", true), cell("h2", "金额", true)),
        row(cell("a", "1"), cell("b", "100")),
      ],
    }),
  );
  const amount = numbered.find((each) => each.reading.value === 100);
  expect(amount?.table).toMatchObject({ rowLabel: "" });
  expect(amount?.label).toBe("金额");

  const periods = figuresInMind(
    stored({
      type: "table",
      attrs: { id: "t2" },
      content: [
        row(cell("h3", "#", true), cell("h4", "2024", true), cell("h5", "2025", true)),
        row(cell("c", "1"), cell("d", "999"), cell("e", "120")),
      ],
    }),
  );
  expect(periods.map((each) => each.label)).toEqual(["#", "2024", "2025"]);
});

test("a genuine first-column label under a period heading keeps its words", () => {
  const figures = figuresInMind(
    stored({
      type: "table",
      attrs: { id: "t1" },
      content: [
        row(cell("h1", "2024年", true), cell("h2", "2025年", true)),
        row(cell("a", "收入"), cell("b", "100")),
      ],
    }),
  );
  const value = figures.find((each) => each.reading.value === 100);
  expect(value?.table).toMatchObject({ rowLabel: "收入", columnLabel: "2025年" });
  expect(value?.label).toBe("收入 · 2025年");
});

test("a row unit cell reaches its numeric cell through the existing reader", () => {
  const figures = figuresInMind(
    stored({
      type: "table",
      attrs: { id: "t1" },
      content: [
        row(cell("h1", "项目", true), cell("h2", "数值", true), cell("h3", "单位", true)),
        row(cell("a", "收入"), cell("b", "12"), cell("c", "万元")),
      ],
    }),
  );
  expect(figures).toHaveLength(1);
  expect(figures[0]?.table).toMatchObject({ row: 1, column: 1, rowLabel: "收入" });
  expect(
    figures[0]?.reading.ambiguous.some(
      (each) => each.kind === "scale" && each.readings.some((reading) => reading.scale === 10_000),
    ),
  ).toBe(true);
});

// protects=a bare cell whose digits look like a mobile number stays an amount under the header's stated unit (#2215); fails_when=the mobile/ID rule drops a 138亿 cell of a table headed 金额（万元）.
test("a mobile-shaped cell under a stated unit header stays an amount", () => {
  const figures = figuresInMind(
    stored({
      type: "table",
      attrs: { id: "t1" },
      content: [
        row(cell("h1", "项目", true), cell("h2", "金额（万元）", true)),
        row(cell("a", "收入"), cell("b", "13800138000")),
      ],
    }),
  );
  expect(figures).toHaveLength(1);
  expect(figures[0]?.reading.value).toBe(13800138000);
  expect(
    figures[0]?.reading.ambiguous.some(
      (each) => each.kind === "scale" && each.readings.some((reading) => reading.scale === 10_000),
    ),
  ).toBe(true);
});

test("a row that only names a group heads the rows below it in their context", () => {
  const figures = figuresInMind(
    stored({
      type: "table",
      attrs: { id: "t1" },
      content: [
        row(cell("h1", "Item", true), cell("h2", "2024", true), cell("h3", "2025", true)),
        row(cell("a", "Revenue:"), cell("b", ""), cell("c", "")),
        row(cell("d", "Total"), cell("e", "100"), cell("f", "120")),
        row(cell("g", "Cost:"), cell("h", ""), cell("i", "")),
        row(cell("j", "Total"), cell("k", "70"), cell("l", "78")),
      ],
    }),
  );
  expect(figures.map((each) => each.context.split("\n").slice(0, 2))).toEqual([
    ["2024", "Revenue:"],
    ["2025", "Revenue:"],
    ["2024", "Cost:"],
    ["2025", "Cost:"],
  ]);
  expect(figures[0]?.table).toMatchObject({ rowLabel: "Total" });
  expect(figures.map((each) => each.label)).toEqual([
    "Total · 2024",
    "Total · 2025",
    "Total · 2024",
    "Total · 2025",
  ]);
});

const value = (number: number | null): ChartValue => ({
  shown: number === null ? "missing" : String(number),
  value: number,
  unit: { kind: "plain" },
  scale: 1,
  citation: null,
  from: { kind: "text", line: 0 },
});
const chart = (
  kind: ChartKind,
  rows: ChartRow[],
  drawn: number[] | null = null,
  cutRows: ChartRow[] = [],
): NodeJSON => ({
  type: CHART_NODE,
  attrs: {
    id: "chart-1",
    kind,
    title: "Forecast 2026",
    drawn,
    source: { kind: "figures" },
    data: { labelHeading: "Year", series: ["2024", "2025", "2026"], rows, cutRows, cutFrom: null },
  },
});

test("charts enumerate real drawn values without category/header/cut-row numbers", () => {
  const figures = figuresInMind(
    stored(
      chart(
        "bar",
        [
          { label: "2024", values: [value(10), value(20), value(99)] },
          { label: "2025", values: [value(30), value(40), value(98)] },
        ],
        [1],
        [{ label: "2023", values: [value(80), value(90), value(97)] }],
      ),
    ),
  );
  expect(figures.map((each) => each.reading.value)).toEqual([20, 40]);
  expect(figures.map((each) => each.locator)).toEqual([
    { kind: "chart", blockId: "chart-1", row: 0, series: 1 },
    { kind: "chart", blockId: "chart-1", row: 1, series: 1 },
  ]);
});

test("scatter includes both actual coordinates of a plotted pair and no unpaired/excess series", () => {
  const figures = figuresInMind(
    stored(
      chart(
        "scatter",
        [
          { label: "A", values: [value(2024), value(20), value(999)] },
          { label: "B", values: [value(2025), value(null), value(998)] },
          { label: "C", values: [value(null), value(30), value(997)] },
        ],
        [0, 1, 2],
      ),
    ),
  );
  expect(figures.map((each) => each.reading.value)).toEqual([2024, 20]);
  expect(figures.map((each) => each.locator)).toEqual([
    { kind: "chart", blockId: "chart-1", row: 0, series: 0 },
    { kind: "chart", blockId: "chart-1", row: 0, series: 1 },
  ]);
});

test("pie values follow actual positive plotted points in its one drawn series", () => {
  const figures = figuresInMind(
    stored(
      chart(
        "pie",
        [
          { label: "A", values: [value(99), value(0)] },
          { label: "B", values: [value(88), value(10)] },
          { label: "C", values: [value(77), value(-1)] },
        ],
        [0, 1],
      ),
    ),
  );
  expect(figures.map((each) => each.reading.value)).toEqual([10]);
});

test("Mind order interleaves paragraphs and chart data", () => {
  expect(
    figuresInMind(
      stored(
        paragraph("p1", text("Revenue £5.")),
        chart("bar", [{ label: "A", values: [value(10)] }], [0]),
        paragraph("p2", text("Margin 20%.")),
      ),
    ).map((each) => each.reading.value),
  ).toEqual([5, 10, 0.2]);
});

test("boolean and malformed calculated nodes do not invent numeric readings", () => {
  const boolean = calc("bool");
  if (!boolean.attrs || typeof boolean.attrs.figure !== "object" || boolean.attrs.figure === null)
    throw new Error("Missing fixture receipt");
  boolean.attrs.figure = {
    ...boolean.attrs.figure,
    value: true,
    shown: "Yes",
    unit: { kind: "yes-no" },
    show: { language: "en", as: "yes-no", decimals: null, scale: null },
  };
  expect(
    figuresInMind(
      stored(
        paragraph("p1", boolean, {
          type: CALCULATED_FIGURE_NODE,
          attrs: { id: "bad", figure: {} },
        }),
      ),
    ),
  ).toEqual([]);
});

test.each([
  { language: "en", prose: "Revenue was £4,979.6m.", caption: "Revenue by segment (£m)" },
  { language: "zh-CN", prose: "营业收入为49.80亿元。", caption: "分部收入（单位：人民币百万元）" },
])(
  "a table cell's figure reads as the $language note around it writes numbers, leaving only its heading's scale to settle",
  ({ prose, caption }) => {
    const cell = (id: string, value: string, header = false): NodeJSON => ({
      type: header ? "tableHeader" : "tableCell",
      content: [paragraph(id, text(value))],
    });
    const blocks = stored(paragraph("prose", text(prose)), paragraph("caption", text(caption)), {
      type: "table",
      attrs: { id: "table" },
      content: [
        { type: "tableRow", content: [cell("h0", "Segment", true), cell("h1", "Q3", true)] },
        { type: "tableRow", content: [cell("c0", "Groceries"), cell("c1", "2,160")] },
      ],
    });
    const figure = figuresInMind(blocks).find((each) => each.reading.chars === "2,160");
    expect(figure?.reading.value).toBe(2160);
    expect(figure?.reading.ambiguous.map((each) => each.kind)).toEqual(["scale"]);
  },
);

// protects=table cell checkText supplies the header row (including Unit columns) and cell labels while keeping figure.context unchanged for staleness hashes (#3825); fails_when=header row or cell labels are omitted or figure.context changes
test("table cell checkText includes the header row and cell labels without changing figure.context (#3825)", () => {
  const cell = (id: string, value: string, header = false): NodeJSON => ({
    type: header ? "tableHeader" : "tableCell",
    content: [paragraph(id, text(value))],
  });
  const blocks = stored(
    paragraph("intro", text("Budget notes.")),
    paragraph("cap", text("Revenue and cost")),
    {
      type: "table",
      attrs: { id: "t1" },
      content: [
        {
          type: "tableRow",
          content: [
            cell("h0", "Item", true),
            cell("h1", "2024", true),
            cell("h2", "2025", true),
            cell("h3", "Unit", true),
          ],
        },
        {
          type: "tableRow",
          content: [
            cell("r1c0", "Cost"),
            cell("r1c1", "70"),
            cell("r1c2", "78"),
            cell("r1c3", "million tonnes"),
          ],
        },
      ],
    },
  );
  const byBlock = figuresByBlock(blocks);
  const figure = byBlock.get("r1c1")?.[0];
  expect(figure?.context).toBe("2024\nCost | 70 | 78 | million tonnes\nRevenue and cost\n70");

  const table = blocks.toArray()[2];
  if (!(table instanceof Y.XmlElement)) throw new Error("Missing table");
  const row = table.toArray()[1];
  if (!(row instanceof Y.XmlElement)) throw new Error("Missing row");
  const cellEl = row.toArray()[1];
  if (!(cellEl instanceof Y.XmlElement)) throw new Error("Missing cell");
  const p = cellEl.toArray()[0];
  if (!(p instanceof Y.XmlElement)) throw new Error("Missing paragraph");
  const checked = checkText({ ...selected(p), figures: byBlock.get("r1c1") ?? [] });
  expect(checked.claim).toBe("70");
  expect(checked.context).toBe(
    [
      "Budget notes.",
      [
        "Table: Revenue and cost",
        "| Item | 2024 | 2025 | Unit |",
        "| Cost | 70 | 78 | million tonnes |",
        "Cell (Cost, 2024): 70",
      ].join("\n"),
    ].join("\n\n"),
  );

  // Text-only cells in the table also receive the structured table context.
  const labelCell = row.toArray()[0];
  if (!(labelCell instanceof Y.XmlElement)) throw new Error("Missing label cell");
  const labelP = labelCell.toArray()[0];
  if (!(labelP instanceof Y.XmlElement)) throw new Error("Missing label paragraph");
  expect(checkText(selected(labelP)).context).toContain("| Item | 2024 | 2025 | Unit |");
});

// protects=a heading immediately before a table is not duplicated as both the section heading above and "Table: <heading>" (#3825); fails_when=the heading appears twice in context or near
test("a heading immediately before a table is not duplicated as a Table: caption (#3825)", () => {
  const cell = (id: string, value: string, header = false): NodeJSON => ({
    type: header ? "tableHeader" : "tableCell",
    content: [paragraph(id, text(value))],
  });
  const blocks = stored(
    { type: "heading", attrs: { id: "h", level: 2 }, content: [text("2025 Figures")] },
    {
      type: "table",
      attrs: { id: "t1" },
      content: [
        { type: "tableRow", content: [cell("h0", "Item", true), cell("h1", "2025", true)] },
        { type: "tableRow", content: [cell("r1c0", "Revenue"), cell("r1c1", "120")] },
      ],
    },
  );
  const table = blocks.toArray()[1];
  if (!(table instanceof Y.XmlElement)) throw new Error("Missing table");
  const row = table.toArray()[1];
  if (!(row instanceof Y.XmlElement)) throw new Error("Missing row");
  const cellEl = row.toArray()[1];
  if (!(cellEl instanceof Y.XmlElement)) throw new Error("Missing cell");
  const p = cellEl.toArray()[0];
  if (!(p instanceof Y.XmlElement)) throw new Error("Missing paragraph");

  const checked = checkText({ ...selected(p), figures: figuresByBlock(blocks).get("r1c1") ?? [] });
  expect(checked.context).toBe(
    [
      "2025 Figures",
      ["| Item | 2025 |", "| Revenue | 120 |", "Cell (Revenue, 2025): 120"].join("\n"),
    ].join("\n\n"),
  );
  expect(checked.near).toBe(checked.context);
});

// protects=table cell checkText caches the table layout per table rather than rebuilding it per cell (#3825, #2512, #2523); fails_when=reading every cell of a 200-row table grows quadratically
test("checkText reads every cell of a 200-row table in bounded time (#3825)", () => {
  const cell = (id: string, value: string, header = false): NodeJSON => ({
    type: header ? "tableHeader" : "tableCell",
    content: [paragraph(id, text(value))],
  });
  const buildTableSentences = (rowCount: number, tag: string) => {
    const rows: NodeJSON[] = [
      {
        type: "tableRow",
        content: [
          cell(`${tag}h0`, "Item", true),
          cell(`${tag}h1`, "2024", true),
          cell(`${tag}h2`, "2025", true),
          cell(`${tag}h3`, "Unit", true),
        ],
      },
      ...Array.from({ length: rowCount }, (_, index) => ({
        type: "tableRow",
        content: [
          cell(`${tag}r${index}c0`, `Line ${index + 1}`),
          cell(`${tag}r${index}c1`, `${100 + index}`),
          cell(`${tag}r${index}c2`, `${200 + index}`),
          cell(`${tag}r${index}c3`, "USD million"),
        ],
      })),
    ];
    const blocks = stored(paragraph(`${tag}cap`, text("Annual summary")), {
      type: "table",
      attrs: { id: `${tag}tbl` },
      content: rows,
    });
    return everySentence(blocks).filter((sentence) => sentence.blockId !== `${tag}cap`);
  };

  const timeBatches = (batches: readonly ReturnType<typeof buildTableSentences>[]) => {
    const started = performance.now();
    let last: string[] = [];
    for (const batch of batches) {
      last = batch.map((sentence) => checkText(sentence).context);
    }
    return { ms: performance.now() - started, last };
  };

  // Warm up JIT, then compare four 50-row tables (800 cells) against one 200-row table (800 cells), best of three.
  timeBatches([buildTableSentences(50, "w")]);
  const smallSamples: number[] = [];
  const bigSamples: number[] = [];
  let contexts: string[] = [];
  for (let run = 0; run < 3; run += 1) {
    const fourSmall = [0, 1, 2, 3].map((k) => buildTableSentences(50, `s${run}_${k}_`));
    smallSamples.push(timeBatches(fourSmall).ms);
    const oneBig = buildTableSentences(200, `b${run}_`);
    expect(oneBig).toHaveLength(800);
    const measured = timeBatches([oneBig]);
    bigSamples.push(measured.ms);
    contexts = measured.last;
  }

  expect(contexts[1]).toContain("Cell (Line 1, 2024): 100");
  expect(contexts.at(-2)).toContain("Cell (Line 200, 2025): 399");
  // Same 800 total cells: O(N) cached takes ~1×; O(N²) uncached rescan takes ~4×.
  expect(Math.min(...bigSamples)).toBeLessThan(Math.min(...smallSamples) * 2.5);
});
