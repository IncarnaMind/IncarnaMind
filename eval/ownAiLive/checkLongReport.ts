/**
 * The report `check-long` checks (#4036): prose sentences and yearly tables in the same share at
 * every length, with errors at known places from start to end. A year's table has the same ports
 * as every other year's, and its wrong cell is that port's figure of another year, so a row
 * judged without its table's heading comes out wrong.
 */
import { randomUUID } from "node:crypto";
import type { JSONContent } from "@tiptap/core";
import { paragraph, table, wordFile } from "../../tests/helpers/word";
import { PORTS_EN, PORTS_ZH } from "../stress-check/fixtures";
import { buildCheckLargeCorpus, type CheckLargeCorpusDoc } from "./checkLarge";
import type { NoteTruthExpected } from "./checkMarkMetrics";
import type { PromptLang } from "./fixtures";

export const MOST_SENTENCES = 400;
export const LEAST_SENTENCES = 50;
/** A table and the prose before it: a length is a number of these. */
export const PART_SENTENCES = 50;
const TABLE_ROWS = 12;
const PROSE_A_PART = PART_SENTENCES - TABLE_ROWS;
const FIRST_YEAR = 2018;
const YEARS = MOST_SENTENCES / PART_SENTENCES;

/** A sentence of the prose, or a row of a table, with what a right check says of it. */
export interface LongReportItem {
  index: number;
  kind: "sentence" | "row";
  /** A sentence's own words; for a row, its cells. */
  text: string;
  expected: NoteTruthExpected;
}

export type LongReportBlock =
  | { kind: "heading"; text: string }
  | { kind: "sentence"; item: LongReportItem }
  | { kind: "table"; header: string[]; rows: { cells: string[]; item: LongReportItem }[] };

export interface LongReport {
  title: string;
  blocks: LongReportBlock[];
  items: LongReportItem[];
}

const grouped = (value: number) => value.toLocaleString("en-US");
const callsOf = (year: number, port: number) =>
  1000 + port * 97 + (year - FIRST_YEAR) * 41 + ((port * (year - FIRST_YEAR)) % 7) * 13;
const cargoOf = (year: number, port: number) =>
  4000 + port * 313 + (year - FIRST_YEAR) * 171 + ((port + year) % 5) * 29;

export function buildLongReport(lang: PromptLang, sentences: number): LongReport {
  if (
    sentences < LEAST_SENTENCES ||
    sentences > MOST_SENTENCES ||
    sentences % PART_SENTENCES !== 0
  ) {
    throw new Error(
      `--sentences takes multiples of ${PART_SENTENCES} from ${LEAST_SENTENCES} to ${MOST_SENTENCES} (got ${sentences})`,
    );
  }
  const zh = lang === "zh";
  const ports = zh ? PORTS_ZH : PORTS_EN;
  const parts = sentences / PART_SENTENCES;
  const prose = buildCheckLargeCorpus(lang, { sentences: parts * PROSE_A_PART }).truth;
  const blocks: LongReportBlock[] = [];
  const items: LongReportItem[] = [];
  const add = (item: Omit<LongReportItem, "index">): LongReportItem => {
    const placed = { index: items.length, ...item };
    items.push(placed);
    return placed;
  };
  for (let part = 0; part < parts; part += 1) {
    prose.slice(part * PROSE_A_PART, (part + 1) * PROSE_A_PART).forEach((each, at) => {
      if (at % 13 === 0) {
        const section = `${part + 1}.${at / 13 + 1}`;
        blocks.push({
          kind: "heading",
          text: zh ? `${section} 泊位运营与营收` : `${section} Berth operations and revenue`,
        });
      }
      const expected = each.expected === "quote-not-found" ? "not-found" : each.expected;
      blocks.push({ kind: "sentence", item: add({ kind: "sentence", text: each.text, expected }) });
    });
    const year = FIRST_YEAR + part;
    const wrongRow = (part * 5 + 3) % TABLE_ROWS;
    blocks.push(
      {
        kind: "heading",
        text: zh ? `${year} 年各港集装箱业务` : `Container traffic of the ports in ${year}`,
      },
      {
        kind: "table",
        header: zh
          ? ["港口", "集装箱船靠泊（次）", "货物吞吐量（千吨）"]
          : ["Port", "Container calls", "Cargo (thousand tonnes)"],
        rows: Array.from({ length: TABLE_ROWS }, (_, port) => {
          const wrong = port === wrongRow;
          const cells = [
            ports[port] ?? "",
            grouped(callsOf(wrong ? otherYear(year) : year, port)),
            grouped(cargoOf(year, port)),
          ];
          return {
            cells,
            item: add({
              kind: "row",
              text: cells.join(" | "),
              expected: wrong ? "contradicted" : "supported",
            }),
          };
        }),
      },
    );
  }
  return { title: zh ? "港口运营年度报告" : "Port operations report", blocks, items };
}

const otherYear = (year: number) => (year === FIRST_YEAR ? year + 1 : year - 1);

/** The Documents the report rests on, the same whatever its length. */
export function buildLongReportSources(lang: PromptLang): CheckLargeCorpusDoc[] {
  const zh = lang === "zh";
  const ports = zh ? PORTS_ZH : PORTS_EN;
  const lines = Array.from({ length: YEARS }, (_, at) => FIRST_YEAR + at).flatMap((year) => [
    `## ${year}`,
    ...Array.from({ length: TABLE_ROWS }, (_, port) => {
      const calls = grouped(callsOf(year, port));
      const cargo = grouped(cargoOf(year, port));
      return zh
        ? `${year} 年，${ports[port]}集装箱船靠泊 ${calls} 次，货物吞吐量 ${cargo} 千吨。`
        : `In ${year}, ${ports[port]} had ${calls} container calls and handled ${cargo} thousand tonnes of cargo.`;
    }),
  ]);
  return [
    ...buildCheckLargeCorpus(lang, { facts: MOST_SENTENCES + 20 }).documents,
    {
      kind: "markdown",
      filename: zh ? "各港集装箱业务-历年.md" : "Container-traffic-by-year.md",
      content: `${[zh ? "# 各港集装箱业务（历年）" : "# Container traffic by year", ...lines].join("\n\n")}\n`,
    },
  ];
}

const textNode = (text: string): JSONContent[] => [{ type: "text", text }];
const block = (type: string, content: JSONContent[], attrs = {}): JSONContent => ({
  type,
  attrs: { id: randomUUID(), ...attrs },
  content,
});

export const noteBlocksOf = (report: LongReport): JSONContent[] =>
  report.blocks.map((each) => {
    if (each.kind === "heading") return block("heading", textNode(each.text), { level: 2 });
    if (each.kind === "sentence") return block("paragraph", textNode(each.item.text));
    const rowOf = (cells: string[], type: string): JSONContent => ({
      type: "tableRow",
      content: cells.map((cell) => ({ type, content: [block("paragraph", textNode(cell))] })),
    });
    return block("table", [
      rowOf(each.header, "tableHeader"),
      ...each.rows.map((row) => rowOf(row.cells, "tableCell")),
    ]);
  });

export const wordFileOf = (report: LongReport): Buffer =>
  wordFile({
    body: [
      paragraph(report.title, { style: "Title" }),
      ...report.blocks.map((each) => {
        if (each.kind === "heading") return paragraph(each.text, { style: "Heading2" });
        if (each.kind === "sentence") return paragraph(each.item.text);
        const rows = table([each.header, ...each.rows.map((row) => row.cells)]);
        return rows.replace("<w:tr>", "<w:tr><w:trPr><w:tblHeader/></w:trPr>");
      }),
      paragraph(""),
    ].join(""),
  });
