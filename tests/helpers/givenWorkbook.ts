/**
 * An Excel file as people hand one over, with what stands where: every cell as Excel shows it, and
 * for a figure the words that name its row and its column.
 */
import { givenDate, givenFigure, givenTime } from "./givenFigures";
import { type RawSheet, xlsxPackage } from "./office";
import { type Random, sentWords } from "./sentWords";

export interface CellPlace {
  /** From 1. */
  row: number;
  /** From 0. */
  column: number;
}

export interface GivenCell extends CellPlace {
  sheet: string;
  /** What the file shows there. */
  shown: string;
  /** What it is, for a report: its number format, or how its words are written. */
  how: string;
  /** For a figure: the cell that names its row, and those that name its column, outermost first. */
  rowHead?: CellPlace;
  columnHeads?: CellPlace[];
  /** The merged cell beside its row and the rows around it. */
  rowGroup?: CellPlace;
  /** Its formula has no saved result: Excel works it out, and so must the app. */
  worked?: true;
}

export interface GivenSheets {
  bytes: Buffer;
  language: "en" | "zh-CN";
  cells: GivenCell[];
  /** The sheets left out unless the User asks for them. */
  hiddenSheets: string[];
  /** Rows set aside by hand, and those only out of view, by sheet. */
  hiddenRows: Record<string, number[]>;
  /** Words the file holds outside its cells, which the reader leaves out. */
  outside: string[];
}

const LABELS = {
  en: {
    sheets: ["Income", "Costs & staff", "Q3 'final'", "Summary <2026>"],
    items: ["North quay", "Freight, inland", "Winter fund", 'Crane "B"', "Staff", "Repairs & fuel"],
    columns: ["Plan", "Actual", "Forecast", "Budget (GBP)", "Change"],
    groups: ["First half", "Second half"],
    regions: ["North", "South", "Islands"],
    dates: "Agreed on",
    times: "Hours",
    label: ["Item", "Division", ""],
    total: "Total",
    title: "Harbour accounts",
    unit: "GBP thousand, unaudited",
    source: "Source: the harbour office",
    more: ["see note", "n/a", "TBC"],
  },
  "zh-CN": {
    sheets: ["收入", "成本与人员", "三季度（终稿）", "汇总"],
    items: ["北码头", "内河货运", "冬季基金", "二号起重机", "人工", "维修、燃油"],
    columns: ["计划", "实际", "预测", "预算（万元）", "同比"],
    groups: ["上半年", "下半年"],
    regions: ["北区", "南区", "海岛"],
    dates: "签订日期",
    times: "工时",
    label: ["项目", "部门", ""],
    total: "合计",
    title: "港口账目",
    unit: "单位：万元，未经审计",
    source: "来源：港务办公室",
    more: ["见附注", "无", "待定"],
  },
} as const;

const escapeXml = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const letter = (column: number) => String.fromCharCode(65 + column);

type Words = "shared" | "rich" | "inline" | "formula" | "phonetic" | "broken";

export function givenWorkbook(rng: Random): GivenSheets {
  const { next, pick } = rng;
  const chance = (share: number) => next() < share;
  const upTo = (most: number) => 1 + Math.floor(next() * most);
  const { language, figure } = sentWords(rng);
  const words = LABELS[language];
  const date1904 = chance(0.1);
  const cells: GivenCell[] = [];
  const outside: string[] = [];
  const hiddenRows: Record<string, number[]> = {};
  const strings: string[] = [];
  const codes: string[] = [];
  let items = 0;

  const styleOf = (code: string) => {
    if (code === "") return 0;
    if (!codes.includes(code)) codes.push(code);
    return codes.indexOf(code) + 1;
  };

  const sheetCount = upTo(4);
  const names = [...words.sheets].slice(0, sheetCount);
  const hidden = names.filter((_, at) => at > 0 && chance(0.15));

  const sheets = names.map((sheet): RawSheet => {
    const grid = new Map<number, Map<number, string>>();
    const rowAttributes = new Map<number, string>();
    const merges: string[] = [];
    const columnsHidden: number[] = [];
    let filter = "";
    let filtered = { from: 0, to: -1 };

    const put = (row: number, column: number, xml: string) => {
      const cellsOfRow = grid.get(row) ?? new Map<number, string>();
      cellsOfRow.set(column, xml);
      grid.set(row, cellsOfRow);
    };
    const ref = (row: number, column: number) => `${letter(column)}${row}`;

    /** Words in a cell, written one of the ways Excel and other programs write them. */
    const text = (row: number, column: number, shown: string, more: Partial<GivenCell> = {}) => {
      if (shown === "") return;
      const as: Words = pick([
        "shared",
        "shared",
        "shared",
        "rich",
        "inline",
        "formula",
        "phonetic",
        "broken",
      ]);
      const t = `<t xml:space="preserve">`;
      const half = Math.ceil([...shown].length / 2);
      const [first, rest] = [[...shown].slice(0, half).join(""), [...shown].slice(half).join("")];
      let value = shown;
      if (as === "inline") {
        put(
          row,
          column,
          `<c r="${ref(row, column)}" t="inlineStr"><is>${t}${escapeXml(shown)}</t></is></c>`,
        );
      } else if (as === "formula") {
        put(
          row,
          column,
          `<c r="${ref(row, column)}" t="str"><f>"x"&amp;1</f><v>${escapeXml(shown)}</v></c>`,
        );
      } else {
        const item = {
          shared: `${t}${escapeXml(shown)}</t>`,
          rich: `<r>${t}${escapeXml(first)}</t></r><r><rPr><b/></rPr>${t}${escapeXml(rest)}</t></r>`,
          phonetic: `${t}${escapeXml(shown)}</t><rPh sb="0" eb="1"><t>ホン</t></rPh><phoneticPr fontId="1"/>`,
          // Alt+Enter in Excel, and a return another program left, which Excel writes as _x000D_.
          broken: `${t}${escapeXml(shown)}_x000D_\n${escapeXml(words.more[0])}</t>`,
        }[as];
        if (as === "broken") value = `${shown} ${words.more[0]}`;
        strings.push(`<si>${item}</si>`);
        put(row, column, `<c r="${ref(row, column)}" t="s"><v>${strings.length - 1}</v></c>`);
      }
      cells.push({ sheet, row, column, shown: value, how: `words, ${as}`, ...more });
    };

    /** A number in a cell, typed in or worked out by a formula with its result saved. */
    const number = (
      row: number,
      column: number,
      given: { stored: string; code: string; shown: string },
      labels: Pick<GivenCell, "rowHead" | "columnHeads" | "rowGroup">,
      formula = "",
    ) => {
      const f = formula ? `<f>${formula}</f>` : "";
      put(
        row,
        column,
        `<c r="${ref(row, column)}" s="${styleOf(given.code)}">${f}<v>${given.stored}</v></c>`,
      );
      cells.push({
        sheet,
        row,
        column,
        shown: given.shown,
        how: given.code || "General",
        ...labels,
      });
    };

    /** A table from this cell; returns the row after its last. */
    const table = (
      top: number,
      corner: number,
      rowCount: number,
    ): { bottom: number; right: number } => {
      const regions = chance(0.2);
      const left = corner + (regions ? 1 : 0);
      const width = 1 + upTo(4);
      const two = width >= 4 && chance(0.4);
      const kinds = Array.from({ length: width }, () =>
        pick(["figure", "figure", "figure", "figure", "date", "time", "words"] as const),
      );
      kinds[0] = "figure";
      // One year above one column may be a row's own value (#2373): only two or more head columns.
      const years = chance(0.25) && kinds.filter((kind) => kind === "figure").length > 1;
      const heads = kinds.map((kind, at) =>
        kind === "date"
          ? words.dates
          : kind === "time"
            ? words.times
            : `${pick(words.columns)} ${at + 1}`,
      );
      let row = top;
      const split = Math.ceil(width / 2);
      if (two) {
        text(row, left + 1, words.groups[0]);
        text(row, left + 1 + split, words.groups[1]);
        merges.push(
          `${ref(row, left + 1)}:${ref(row, left + split)}`,
          `${ref(row, left + 1 + split)}:${ref(row, left + width)}`,
        );
        row++;
      }
      if (regions) text(row, corner, words.label[1]);
      text(row, left, pick(words.label));
      heads.forEach((head, at) => {
        const column = left + 1 + at;
        if (!years || kinds[at] !== "figure") {
          text(row, column, head);
          return;
        }
        const year = String(2030 - at);
        put(row, column, `<c r="${ref(row, column)}"><v>${year}</v></c>`);
        cells.push({ sheet, row, column, shown: year, how: "year" });
      });
      const headRow = row;
      const headsOf = (at: number): CellPlace[] => [
        ...(two ? [{ row: top, column: left + 1 + (at < split ? 0 : split) }] : []),
        { row: headRow, column: left + 1 + at },
      ];
      row++;
      const first = row;
      let region: CellPlace | undefined;
      for (let count = 0; count < rowCount; count++, row++) {
        if (regions && count % 3 === 0) {
          region = { row, column: corner };
          text(row, corner, words.regions[(count / 3) % 3] ?? "");
          if (count + 2 >= rowCount) region = undefined;
          else merges.push(`${ref(row, corner)}:${ref(row + 2, corner)}`);
        }
        if (!regions && rowCount > 4 && chance(0.05)) {
          text(row, left, pick(words.groups));
          continue;
        }
        items++;
        text(row, left, `${pick(words.items)} ${items}`);
        kinds.forEach((kind, at) => {
          const column = left + 1 + at;
          const labels = {
            rowHead: { row, column: left },
            columnHeads: headsOf(at),
            ...(region ? { rowGroup: region } : {}),
          };
          const odd = next();
          if (kind !== "figure" && chance(0.1)) return;
          if (kind === "date") number(row, column, givenDate(rng, date1904), labels);
          else if (kind === "time") number(row, column, givenTime(rng), labels);
          else if (kind === "words" || odd < 0.03) text(row, column, pick(words.more));
          else if (odd < 0.06) {
            put(row, column, `<c r="${ref(row, column)}" t="e"><f>A1/0</f><v>#DIV/0!</v></c>`);
            cells.push({ sheet, row, column, shown: "#DIV/0!", how: "error" });
          } else if (odd < 0.09) text(row, column, figure(), labels);
          else number(row, column, givenFigure(rng, figure()), labels, chance(0.15) ? "1+1" : "");
        });
      }
      const last = row - 1;
      if (chance(0.5)) {
        text(row, left, words.total);
        const labels = { rowHead: { row, column: left }, columnHeads: headsOf(0) };
        const sum = `SUM(${ref(first, left + 1)}:${ref(last, left + 1)})`;
        if (chance(0.8)) number(row, left + 1, givenFigure(rng, figure()), labels, sum);
        else {
          put(row, left + 1, `<c r="${ref(row, left + 1)}"><f>${sum}</f></c>`);
          cells.push({ sheet, row, column: left + 1, shown: "", how: "no result", worked: true });
        }
        row++;
      }
      if (rowCount > 3 && chance(0.2)) {
        const at = first + upTo(rowCount - 2);
        const how = pick(["hand", "filter", "group"] as const);
        if (!rowAttributes.has(at)) {
          rowAttributes.set(at, ` hidden="1"${how === "group" ? ' outlineLevel="1"' : ""}`);
          const outside = at < filtered.from || at > filtered.to;
          if (outside && (how === "hand" || (how === "filter" && filter !== "")))
            hiddenRows[sheet] = [...(hiddenRows[sheet] ?? []), at];
          if (how === "filter" && filter === "") {
            // A file doesn't say which rows of a filtered table were hidden by hand.
            hiddenRows[sheet] = (hiddenRows[sheet] ?? []).filter((r) => r < headRow || r > last);
            filtered = { from: headRow, to: last };
            filter = `<autoFilter ref="${ref(headRow, left)}:${ref(last, left + width)}"><filterColumn colId="0"><filters><filter val="x"/></filters></filterColumn></autoFilter>`;
          }
        }
      }
      if (chance(0.1)) columnsHidden.push(left + width);
      return { bottom: row, right: left + width };
    };

    const left = chance(0.6) ? 0 : upTo(2);
    let row = chance(0.6) ? 1 : 1 + upTo(3);
    if (chance(0.4)) {
      text(row, left, words.title);
      if (chance(0.6)) merges.push(`${ref(row, left)}:${ref(row, left + 3)}`);
      row++;
      if (chance(0.5)) text(row++, left, words.unit);
      if (chance(0.6)) row++;
    }
    const long = chance(0.15);
    const size = () => (long ? 60 + upTo(120) : 1 + upTo(12));
    const { bottom, right } = table(row, left, size());
    const beside = chance(0.2) ? table(row, right + 2, 1 + upTo(8)).bottom : 0;
    row = Math.max(bottom, beside);
    if (chance(0.3)) row = table(row + upTo(3), left, size()).bottom;
    if (chance(0.3)) text(row + 1, left, words.source);

    let rels = "";
    let extra = "";
    if (chance(0.1)) {
      rels = "comments";
      outside.push(`${words.more[2]} ${figure()}`);
      extra = outside.at(-1) ?? "";
    }
    const rows = [...grid]
      .sort(([a], [b]) => a - b)
      .map(([number, columns]) => {
        const inOrder = [...columns].sort(([a], [b]) => a - b).map(([, xml]) => xml);
        return `<row r="${number}"${rowAttributes.get(number) ?? ""}>${inOrder.join("")}</row>`;
      });
    const cols = columnsHidden
      .map(
        (column) =>
          `<col min="${column + 1}" max="${column + 1}" width="0" hidden="1" customWidth="1"/>`,
      )
      .slice(0, 1);
    return {
      name: sheet,
      xml: `<sheetFormatPr defaultColWidth="24" defaultRowHeight="15"/>${cols.length > 0 ? `<cols>${cols.join("")}</cols>` : ""}<sheetData>${rows.join("")}</sheetData>${filter}${
        merges.length > 0
          ? `<mergeCells>${merges.map((merge) => `<mergeCell ref="${merge}"/>`).join("")}</mergeCells>`
          : ""
      }`,
      ...(rels ? { rels: `<!--${escapeXml(extra)}-->` } : {}),
      ...(hidden.includes(sheet) ? { state: pick(["hidden", "veryHidden"] as const) } : {}),
    };
  });

  const comments = outside.map((note, at) => ({
    name: `xl/comments${at + 1}.xml`,
    data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><comments xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><authors><author>x</author></authors><commentList><comment ref="A1" authorId="0"><text><t>${escapeXml(note)}</t></text></comment></commentList></comments>`,
  }));
  let noted = 0;
  const bytes = xlsxPackage({
    sheets: sheets.map((sheet) =>
      sheet.rels
        ? {
            ...sheet,
            rels: `<Relationship Id="rIdC" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="../comments${++noted}.xml"/>`,
          }
        : sheet,
    ),
    styles: `<numFmts count="${codes.length}">${codes
      .map(
        (code, at) =>
          `<numFmt numFmtId="${164 + at}" formatCode="${escapeXml(code).replaceAll('"', "&quot;")}"/>`,
      )
      .join("")}</numFmts><cellXfs count="${codes.length + 1}"><xf numFmtId="0"/>${codes
      .map((_, at) => `<xf numFmtId="${164 + at}" applyNumberFormat="1"/>`)
      .join("")}</cellXfs>`,
    sharedStrings: strings,
    ...(date1904 ? { date1904 } : {}),
    parts: comments,
  });
  return { bytes, language, cells, hiddenSheets: hidden, hiddenRows, outside };
}
