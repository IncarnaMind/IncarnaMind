/** A table of a made Word file: merged and nested cells, headings of two rows, rows in controls. */
import type { GivenLine } from "./givenText";
import { cellOf, controlled, plainCell, spanned, type WordPieces } from "./givenWordParts";
import type { Random } from "./sentWords";
import { run, table, tracked } from "./word";

const CELL_WAYS = [
  "plain",
  "plain",
  "plain",
  "control",
  "two lines",
  "raised mark",
  "control around",
];

export function wordTable(
  { next, pick }: Random,
  { language, words, figure, id, who, leftOut, amount }: WordPieces,
  line: (text: string, how: string, heads?: GivenLine["heads"]) => void,
): string {
  const chance = (of: number) => next() < of;
  const zh = language !== "en";
  const wide = 2 + Math.floor(next() * 3);
  const grouped = chance(0.35);
  const rowsGrouped = chance(0.3);
  const lead = rowsGrouped ? 2 : 1;
  const names = Array.from({ length: wide }, (_, at) =>
    chance(0.6)
      ? `${2022 + at}`
      : `${pick(zh ? ["预算", "实际", "差额"] : ["Budget", "Actual", "Change"])} ${at + 1}`,
  );
  const groups = names.map(
    (_, at) =>
      (zh ? ["上半年", "下半年"] : ["First half", "Second half"])[at < wide / 2 ? 0 : 1] ?? "",
  );
  const rows: string[] = [];
  const row = (cells: string) => rows.push(`<w:tr>${cells}</w:tr>`);
  const long = chance(0.12);
  const label = zh ? "项目" : "Item";
  const side = zh ? "地区" : "Region";

  if (grouped) {
    const first = groups.lastIndexOf(groups[0] ?? "") + 1;
    row(
      "x".repeat(lead).replace(/x/g, () => plainCell("")) +
        plainCell(groups[0] ?? "", spanned(first)) +
        (wide > first ? plainCell(groups[first] ?? "", spanned(wide - first)) : ""),
    );
    const cells = Array.from({ length: lead + wide }, (_, at) =>
      at === lead ? (groups[0] ?? "") : at === lead + first ? (groups[first] ?? "") : "",
    );
    line(cells.join("\t"), "group heading");
  }
  const leads = rowsGrouped ? [side, label] : [label];
  const heading = [...leads, ...names];
  row(heading.map((each) => plainCell(each)).join(""));
  line(heading.join("\t"), "table heading");
  const heads = [
    ...leads.map(() => []),
    ...names.map((name, at) => (grouped ? [groups[at] ?? "", name] : [name])),
  ];

  let group = "";
  const count = long ? 60 + Math.floor(next() * 90) : 2 + Math.floor(next() * 5);
  for (let at = 0; at < count; at++) {
    const own = `${pick(words.subjects)} ${at + 1}`;
    const starts = at % 3 === 0;
    if (starts) group = `${pick(words.headings)} ${figure()}`;
    const shown: string[] = rowsGrouped ? [group, own] : [own];
    let cells =
      (rowsGrouped
        ? plainCell(starts ? group : "", `<w:vMerge${starts ? ' w:val="restart"' : ""}/>`)
        : "") + plainCell(own);
    let how = "table";
    for (let column = 0; column < wide; column++) {
      const { shown: text } = amount();
      const way = pick(CELL_WAYS);
      if (chance(0.06)) {
        shown.push("");
        cells += plainCell("");
      } else if (way === "control") {
        shown.push(text);
        cells += cellOf(`<w:p>${controlled(id(), run(text))}</w:p>`);
      } else if (way === "control around") {
        how = "cell in a control";
        shown.push(text);
        cells += controlled(id(), plainCell(text));
      } else if (way === "two lines") {
        const second = figure();
        shown.push(`${text} ${second}`);
        cells += cellOf(`<w:p>${run(text)}</w:p><w:p>${run(second)}</w:p>`);
      } else if (way === "raised mark") {
        shown.push(`${text}²`);
        cells += cellOf(`<w:p>${run(text)}${run("2", { vertical: "superscript" })}</w:p>`);
      } else {
        shown.push(text);
        cells += plainCell(text);
      }
    }
    if (chance(0.05)) {
      const gone = figure();
      leftOut.push({ text: gone, how: "deleted row" });
      rows.push(
        `<w:tr><w:trPr><w:del w:id="${id()}" w:author="${who()}" w:date="2026-10-02T09:00:00Z"/></w:trPr>${Array.from(
          { length: lead + wide },
          (_, column) =>
            cellOf(
              `<w:p>${column === lead ? tracked("del", id(), who(), gone) : ""}</w:p>`,
              rowsGrouped && column === 0 ? "<w:vMerge/>" : "",
            ),
        ).join("")}</w:tr>`,
      );
    }
    if (chance(0.08)) {
      rows.push(controlled(id(), `<w:tr>${cells}</w:tr>`));
      how = "row in a control";
    } else row(cells);
    line(shown.join("\t"), how, heads);
  }
  if (chance(0.4)) {
    const totals = names.map(() => figure());
    row(plainCell(words.total, spanned(lead)) + totals.map((each) => plainCell(each)).join(""));
    line([words.total, ...(lead > 1 ? [""] : []), ...totals].join("\t"), "total", heads);
  }
  if (chance(0.1)) {
    const inside = [
      [pick(words.subjects), figure()],
      [pick(words.subjects), figure()],
    ];
    row(cellOf(`${table(inside)}<w:p/>`, spanned(lead + wide)));
    line(inside.flat().join(" ") + "\t".repeat(lead + wide - 1), "table in a cell");
  }
  return `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid>${'<w:gridCol w:w="2000"/>'.repeat(lead + wide)}</w:tblGrid>${rows.join("")}</w:tbl><w:p/>`;
}
