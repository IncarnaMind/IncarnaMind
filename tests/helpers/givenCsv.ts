/** A CSV as programs export one, with what stands in each of its cells. */
import type { GivenCell, GivenSheets } from "./givenWorkbook";
import { type Random, sentWords } from "./sentWords";

const TEXT = {
  en: {
    head: ["Item", "Plan", "Actual (GBP, net)", "Note", "Agreed on"],
    items: ["North quay", "Freight, inland", 'Crane "B"', "Repairs; fuel", "Staff"],
    notes: ["see note", "two\nlines", "checked, final", "", "50% paid"],
    title: ["Harbour accounts", "Harbour accounts, March 2026", "Harbour accounts; March"],
  },
  "zh-CN": {
    head: ["项目", "计划", "实际（万元，净额）", "备注", "签订日期"],
    items: ["北码头", "货运,内河", "二号“起重机”", "维修;燃油", "人工"],
    notes: ["见附注", "两行\n备注", "已核对，最终", "", "已付50%"],
    title: ["港口账目", "港口账目,2026年3月", "港口账目;三月"],
  },
} as const;

/** How the program writes a figure of "12,345" and its decimals. */
const MANNERS: readonly { delimiters: string[]; write(plain: string): string }[] = [
  { delimiters: [",", ";", "\t", "|"], write: (plain) => plain },
  { delimiters: [",", ";", "\t", "|"], write: (plain) => `${plain}.50` },
  { delimiters: [",", ";", "\t"], write: (plain) => `${plain.slice(0, 2)},${plain.slice(2)}` },
  { delimiters: [";", "\t"], write: (plain) => `${plain.slice(0, 2)}.${plain.slice(2)},50` },
  { delimiters: [";"], write: (plain) => `${plain},75` },
  { delimiters: [",", ";"], write: (plain) => `-${plain}` },
  { delimiters: [",", "\t"], write: (plain) => `£${plain}.00` },
  { delimiters: [",", ";"], write: (plain) => `(${plain})` },
  { delimiters: [",", ";"], write: (plain) => `${plain}%` },
];

export function givenCsv(rng: Random): GivenSheets & { delimiter: string; encoding: string } {
  const { next, pick } = rng;
  const chance = (share: number) => next() < share;
  const { language, figure } = sentWords(rng);
  const words = TEXT[language];
  const { delimiters, write } = pick(MANNERS);
  const delimiter = pick(delimiters);
  const end = pick(["\r\n", "\r\n", "\n", "\r"]);
  const all = chance(0.2);
  const cells: GivenCell[] = [];
  const lines: string[] = [];

  const quoted = (value: string) =>
    all || /["\r\n]/.test(value) || value.includes(delimiter)
      ? `"${value.replaceAll('"', '""')}"`
      : value;
  const line = (
    values: readonly string[],
    heads: (at: number) => Partial<GivenCell> = () => ({}),
  ) => {
    const row = lines.length + 1;
    values.forEach((shown, column) => {
      if (shown.trim() !== "")
        cells.push({
          sheet: "",
          row,
          column,
          shown,
          how: `${JSON.stringify(delimiter)}`,
          ...heads(column),
        });
    });
    lines.push(values.map(quoted).join(delimiter));
  };

  const width = 2 + Math.floor(next() * 4);
  const cellLists = delimiter === "," && width >= 3 && chance(0.2);
  const listSep = pick([";", "|"]);
  const varyingList = chance(0.5);
  if (chance(0.15)) {
    line([pick(words.title), ...(chance(0.5) ? Array.from({ length: width - 1 }, () => "") : [])]);
    if (chance(0.5)) lines.push("");
  }
  line(words.head.slice(0, width));
  const headRow = lines.length;
  const count = chance(0.2) ? 60 + Math.floor(next() * 100) : 1 + Math.floor(next() * 12);
  for (let item = 1; item <= count; item++) {
    const listLen = varyingList ? 1 + Math.floor(next() * 3) : 2;
    const listCell = Array.from({ length: listLen }, (_, at) => `${1 + ((item + at) % 14)}`).join(
      listSep,
    );
    const values = cellLists
      ? [`${pick(words.items)} ${item}`, listCell, write(figure().replace(",", ""))]
      : [`${pick(words.items)} ${item}`, write(figure().replace(",", ""))];
    if (!cellLists && width > 2) values.push(chance(0.1) ? "" : write(figure().replace(",", "")));
    if (width > 3) values.push(pick(words.notes));
    if (width > 4) values.push(pick(["2026-03-14", "14/03/2026", "14.03.2026"]));
    const row = lines.length + 1;
    line(values, (column) =>
      column === 2 || (!cellLists && column === 1)
        ? { rowHead: { row, column: 0 }, columnHeads: [{ row: headRow, column }] }
        : {},
    );
  }
  const text = `${lines.join(end)}${chance(0.7) ? end : ""}`;
  const encoding = pick(["utf-8", "utf-8", "utf-8 with mark", "utf-16le with mark"]);
  const bytes =
    encoding === "utf-16le with mark"
      ? Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")])
      : Buffer.from(`${encoding === "utf-8" ? "" : "\uFEFF"}${text}`, "utf8");
  return {
    bytes,
    language,
    cells,
    hiddenSheets: [],
    hiddenRows: {},
    outside: [],
    delimiter,
    encoding,
  };
}
