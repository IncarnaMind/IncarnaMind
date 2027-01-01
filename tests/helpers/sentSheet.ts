/** A column of words and figures as documents write them, and what is read of them in an Excel file. */
import { deflateRawSync } from "node:zlib";
import { cellIndex } from "../../src/core/documents/formats/sheetLayout";
import { readWorkbook } from "../../src/core/documents/formats/xlsx";
import { figureCell } from "../../src/core/exports/figureCells";
import { writeXlsx } from "../../src/core/exports/xlsx";
import { unzip } from "./docx";
import { packageFaults } from "./sentPackage";
import type { Random } from "./sentWords";

const TEXTS = [
  "=SUM(A1:A3)",
  "+44 20 7946 0000",
  "-",
  "@home",
  "'quoted",
  "007",
  "1/2",
  "3-4",
  "a\nb",
  " lead",
  "trail ",
  "\ttab",
  "_x000D_",
  "_x0041_",
  "<b>&amp;</b>",
  "\u{1F4C8}",
  "王丽",
  "“重点”",
  "TRUE",
  "#N/A",
  "1E5",
  "12345678901234567890",
  "]]>",
  "a\u00a0b",
  "",
  "\u2028z",
  "x".repeat(400),
];

/** What stands around a figure: before it, its scale, after it, and what they multiply it by. */
const AROUND: readonly [before: string, scale: string, after: string, by: number][] = [
  ["", "", "", 1],
  ["$", "", "", 1],
  ["£", "bn", "", 1e9],
  ["US$", "m", "", 1e6],
  ["HK$", " million", "", 1e6],
  ["RMB ", "", "", 1],
  ["", "k", "", 1e3],
  ["", "万", "元", 1e4],
  ["", "亿", "元", 1e8],
  ["", "百万", "元", 1e6],
  ["", "", "人", 1],
  ["", "", " tonnes", 1],
  ["", "", "x", 1],
  ["", "", "%", 0.01],
  ["", "", "‰", 0.001],
];

const SIGNS: readonly [before: string, after: string, by: number][] = [
  ["", "", 1],
  ["", "", 1],
  ["-", "", -1],
  ["−", "", -1],
  ["(", ")", -1],
  ["+", "", 1],
];

const SHEET_NAMES = ["Table", "a/b:c*[d]?", "'x'", "x".repeat(50), "History", "表 1", ""];

/** A figure's words with its sign, grouping and spaces written one way. */
const plain = (words: string) =>
  words
    .replace(/[\s,]/g, "")
    .replace("−", "-")
    .replace(/^\+/, "")
    .replace(/^(\D*)\((.*)\)$/, "-$1$2")
    .replace(/^(\D+)-/, "-$1");
const numberIn = (words: string) => Number(plain(words).replace(/[^\d.-]/g, ""));
const near = (one: number, two: number) => Math.abs(one - two) <= Math.abs(two) * 1e-9 + 1e-12;

/** One Excel file of 40 cells: what its reader sees that isn't what was written. */
export async function sheetFaults({ next, pick }: Random): Promise<string[]> {
  const language = pick(["en", "zh-CN"] as const);
  const cells = Array.from({ length: 40 }, () => {
    if (next() < 0.25) return { words: pick(TEXTS), value: 0, figure: null };
    const decimals = pick([0, 0, 1, 2, 3]);
    const number = Number((next() * pick([1, 10, 1e3, 1e5, 1e7, 1e9])).toFixed(decimals));
    const digits = number.toLocaleString("en-US", {
      useGrouping: next() < 0.6,
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    });
    const [before, scale, after, by] = pick(AROUND);
    const [open, close, sign] = pick(SIGNS);
    const words = `${open}${before}${digits}${scale}${after}${close}`;
    return { words, value: sign * number * by, figure: figureCell(words, language) };
  });
  const rows = cells.map(({ words, figure }, index) => ({
    id: `row-${index}`,
    cells: [
      figure
        ? { column: "a", value: figure.value, format: figure.format }
        : { column: "a", value: { kind: "text" as const, text: words } },
    ],
  }));
  const data = writeXlsx(
    { sheets: [{ id: "sheet", name: pick(SHEET_NAMES), columns: [{ id: "a" }], rows }] },
    deflateRawSync,
    { author: "IncarnaMind", created: "2026-10-19T09:30:00.000Z" },
  );
  const faults = packageFaults(unzip(Buffer.from(data)));
  const [sheet] = (await readWorkbook(data, undefined, {})).sheets;
  cells.forEach(({ words, value, figure }, index) => {
    const held = sheet?.cells.find((each) => each.row === index + 1 && each.column === 0);
    const shown = sheet?.layout?.shown.get(cellIndex(index + 1, 0))?.text ?? held?.value ?? "";
    if (!figure) {
      if (shown.trim() !== words.trim())
        faults.push(`${JSON.stringify(words.slice(0, 60))} reads ${JSON.stringify(shown)}`);
      return;
    }
    if (figure.value.kind !== "number") {
      faults.push(`${words} is a ${figure.value.kind}`);
      return;
    }
    if (!near(figure.value.number, value))
      faults.push(`${words} is ${figure.value.number}, not ${value}`);
    const same =
      plain(shown) === plain(words) ||
      (words.includes("‰") && near(numberIn(shown) * 10, numberIn(words))) ||
      (/[万亿]/.test(words) && near(numberIn(shown), value));
    if (!same && value !== 0) faults.push(`${words} is shown as ${shown}`);
  });
  return faults;
}
