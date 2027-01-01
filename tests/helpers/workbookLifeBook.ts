/**
 * Seeded office workbooks and Excel-style mutations for the workbook whole-life walk.
 * Every workbook includes several sheets, merged titles, two header rows, empty rows, SUM totals,
 * cross-sheet formulas, currencies, percentages, dates, negative numbers in brackets, numbers kept
 * as text, hidden rows/columns/sheets, Chinese sheet names and headers, and an embedded chart.
 */
import { formatNumber } from "../../src/core/documents/formats/numberText";
import { columnName } from "../../src/shared/units";
import { type RawSheet, xlsxPackage } from "./office";
import type { Random } from "./sentWords";

export type LifeLanguage = "en" | "zh-CN";

export type MutationKind =
  | "figure-corrected"
  | "row-added-middle"
  | "column-removed"
  | "sheet-renamed"
  | "sheet-moved"
  | "sheet-hidden"
  | "new-hidden-sheet";

export interface ExpectedCell {
  sheet: string;
  row: number;
  column: number;
  shown: string;
  hiddenRow?: boolean;
  hiddenCol?: boolean;
  worked?: boolean;
}

export interface ExpectedChart {
  sheet: string;
  categories: string[];
  values: number[];
}

export interface LifeModel {
  language: LifeLanguage;
  date1904: boolean;
  /** Sheet names (detail, summary, hidden, extra). */
  detailName: string;
  summaryName: string;
  hiddenName: string;
  extraName: string;
  hiddenState: "hidden" | "veryHidden";
  /** Whether the extra sheet is currently hidden. */
  extraHidden: boolean;
  /** Optional added hidden sheet (from `new-hidden-sheet`). */
  scratchHiddenName: string | null;
  /** Order of sheets in xl/workbook.xml. */
  order: ("detail" | "summary" | "hidden" | "extra" | "scratch")[];
  /** Whether the removable non-key column (col 4 = Date) is present on Detail. */
  hasDateCol: boolean;
  /** Whether Detail has ~65 rows (2 units) to exercise cross-unit row shifts. */
  longDetail: boolean;
  /** Whether SUM & cross-sheet formulas omit cached `<v>` so the app works them out. */
  omitCachedFormulas: boolean;
  currencyFmt: string;
  percentFmt: string;
  bracketFmt: string;
  dateFmt: string;
  rows: {
    id: string;
    label: string;
    amount: number;
    rate: number;
    variance: number;
    dateSerial: number;
    code: string;
    hiddenColVal: number;
    hiddenRow: boolean;
  }[];
  /** Static row on Summary (unaffected by Detail edits). */
  summaryStaticLabel: string;
  summaryStaticAmount: number;
  /** Hidden sheet marker & figure. */
  hiddenMarker: string;
  hiddenFigure: number;
  /** Extra sheet marker & figure. */
  extraMarker: string;
  extraFigure: number;
}

export interface BuiltLifeBook {
  bytes: Buffer;
  model: LifeModel;
  /** Every non-empty cell on visible sheets (with hiddenRow/hiddenCol flags). */
  visibleCells: ExpectedCell[];
  /** Every non-empty cell on hidden sheets. */
  hiddenCells: ExpectedCell[];
  hiddenSheets: string[];
  hiddenRowsBySheet: Record<string, number[]>;
  hiddenColsBySheet: Record<string, number[]>;
  chart: ExpectedChart;
  /** Tracked cells for Citations and Note/Word checks. */
  places: {
    /** Row of the mutable key figure on Detail (col 1). */
    mutableRow: number;
    mutableLabel: string;
    mutableShown: string;
    mutableAmount: number;
    /** Row of the untouched stable figure on Detail (col 1); may shift if a row is inserted above it. */
    stableRow: number;
    stableLabel: string;
    stableShown: string;
    /** Row of the SUM total on Detail (col 1). */
    totalRow: number;
    totalShown: string;
    /** Row on Detail whose Date column cell (col 4) may be removed by `column-removed`. */
    dateRow: number;
    dateShown: string;
    /** Cross-sheet total cell on Summary (col 1). */
    summaryTotalRow: number;
    summaryTotalShown: string;
    /** Untouched static row on Summary (col 1). */
    summaryStaticRow: number;
    summaryStaticShown: string;
    /** Tracked cell on Extra sheet (may become hidden by `sheet-hidden`). */
    extraRow: number;
    extraShown: string;
  };
}

const LABELS = {
  en: {
    detailNames: ["Income", "Q3 'ops' & costs", "Harbour revenue"],
    detailRenamed: "Income Revised",
    summaryNames: ["Summary", "Overview <2026>"],
    hiddenNames: ["Internal Rates", "Assumptions"],
    extraNames: ["Regional Notes", "Depot Annex"],
    scratchName: "Scratch Hidden",
    title: "Harbour financial accounts",
    unit: "GBP thousand, unaudited",
    groupLeft: "Core figures",
    groupRight: "Reference",
    headers: ["Item", "Revenue", "Margin", "Variance", "Agreed", "Ref Code", "Internal"],
    items: [
      "North quay",
      "South berth",
      "Inland freight",
      "Winter reserve",
      "Crane hire",
      "Depot repairs",
    ],
    insertedItem: "Midyear adjustment",
    total: "Total",
    summaryTitle: "Executive summary",
    summaryHead: ["Metric", "Value"],
    summaryTotalLabel: "Combined revenue",
    summaryFirstLabel: "Lead segment",
    summaryStaticLabel: "Fixed retainer",
    hiddenHead: ["Rate Key", "Rate Value"],
    hiddenMarker: "HiddenBenchMark",
    extraHead: ["Annex Item", "Amount"],
    extraMarker: "DepotBuffer",
  },
  "zh-CN": {
    detailNames: ["收入明细", "三季度（终稿）", "港口营收"],
    detailRenamed: "收入修订",
    summaryNames: ["汇总表", "总览"],
    hiddenNames: ["内部费率", "测算假设"],
    extraNames: ["区域附表", "码头备查"],
    scratchName: "草稿隐藏",
    title: "港口财务账目",
    unit: "单位：万元，未经审计",
    groupLeft: "核心数据",
    groupRight: "参考信息",
    headers: ["项目", "收入", "利润率", "差异", "日期", "编号", "内部列"],
    items: ["北码头", "南泊位", "内河货运", "冬季储备", "岸桥租赁", "堆场维修"],
    insertedItem: "年中调整项",
    total: "合计",
    summaryTitle: "管理层汇总",
    summaryHead: ["指标", "数值"],
    summaryTotalLabel: "总收入",
    summaryFirstLabel: "主营分部",
    summaryStaticLabel: "固定顾问费",
    hiddenHead: ["费率项", "费率值"],
    hiddenMarker: "机密暗号",
    extraHead: ["附表项目", "金额"],
    extraMarker: "备查准备金",
  },
} as const;

const escapeXml = (s: string) =>
  s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

const quoteSheet = (name: string) => `'${name.replaceAll("'", "''")}'`;

const REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships";
const rel = (id: string, type: string, target: string) =>
  `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`;
const relsXml = (items: string) =>
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${REL_NS}">${items}</Relationships>`;

const chartDrawingXml = () =>
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><xdr:twoCellAnchor><xdr:from><xdr:col>8</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>1</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:to><xdr:col>14</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>14</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to><xdr:graphicFrame><xdr:nvGraphicFramePr><xdr:cNvPr id="2" name="Revenue Chart"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart r:id="rId1"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor></xdr:wsDr>`;

function chartXmlOf(sheetName: string, firstRow: number, lastRow: number): string {
  const q = quoteSheet(sheetName);
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">` +
    `<c:chart><c:plotArea><c:layout/><c:barChart><c:barDir val="col"/><c:grouping val="clustered"/>` +
    `<c:ser><c:idx val="0"/><c:order val="0"/>` +
    `<c:cat><c:strRef><c:f>${escapeXml(q)}!$A$${firstRow}:$A$${lastRow}</c:f></c:strRef></c:cat>` +
    `<c:val><c:numRef><c:f>${escapeXml(q)}!$B$${firstRow}:$B$${lastRow}</c:f></c:numRef></c:val>` +
    `</c:ser><c:axId val="1"/><c:axId val="2"/></c:barChart>` +
    `<c:catAx><c:axId val="1"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:axPos val="b"/><c:crossAx val="2"/></c:catAx>` +
    `<c:valAx><c:axId val="2"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:axPos val="l"/><c:crossAx val="1"/></c:valAx>` +
    `</c:plotArea><c:plotVisOnly val="1"/></c:chart></c:chartSpace>`
  );
}

/** Creates an initial seeded office workbook model. */
export function createLifeModel(rng: Random): LifeModel {
  const language: LifeLanguage = rng.next() < 0.5 ? "en" : "zh-CN";
  const words = LABELS[language];
  const date1904 = rng.next() < 0.15;
  const currencyFmt =
    language === "en" ? rng.pick(['"£"#,##0', '"$"#,##0.00']) : rng.pick(['"¥"#,##0', "#,##0.00"]);
  const percentFmt = rng.pick(["0.0%", "0.00%"]);
  const bracketFmt =
    language === "en" ? rng.pick(["#,##0;(#,##0)", '"$"#,##0;("$"#,##0)']) : "#,##0;(#,##0)";
  const dateFmt = language === "en" ? rng.pick(["yyyy-mm-dd", "dd/mm/yyyy"]) : 'yyyy"年"m"月"d"日"';
  const randInt = (lo: number, hi: number) => lo + Math.floor(rng.next() * (hi - lo + 1));
  const codes = ["00445790", "02139", "007", "+44 20 7946 0000", "000812", "12345678901234567890"];

  const longDetail = rng.next() < 0.2;
  const count = longDetail ? 62 : 4 + (rng.next() < 0.5 ? 1 : 0);
  const rows = Array.from({ length: count }, (_, i) => {
    // Keep each row's primary figure distinct so citations & checks uniquely identify it.
    const base = 1_100 + i * 73 + randInt(1, 29);
    const amount = currencyFmt.includes(".00") ? base + 0.5 : base;
    const rate = Number((0.05 + (i % 8) * 0.035 + randInt(1, 9) * 0.001).toFixed(4));
    const variance = -(120 + i * 17 + randInt(1, 9));
    const dateSerial = (date1904 ? 44_650 : 46_112) + (i % 30) * 11;
    const suffix = longDetail ? ` #${i + 1}` : "";
    return {
      id: `r${i}`,
      label: `${words.items[i % words.items.length]}${suffix}`,
      amount,
      rate,
      variance,
      dateSerial,
      code: codes[i % codes.length] ?? "007",
      hiddenColVal: 8_000 + i * 11,
      hiddenRow: i === 2,
    };
  });

  return {
    language,
    date1904,
    detailName: rng.pick(words.detailNames),
    summaryName: rng.pick(words.summaryNames),
    hiddenName: rng.pick(words.hiddenNames),
    extraName: rng.pick(words.extraNames),
    hiddenState: rng.next() < 0.5 ? "hidden" : "veryHidden",
    extraHidden: false,
    scratchHiddenName: null,
    order: ["detail", "summary", "hidden", "extra"],
    hasDateCol: true,
    longDetail,
    omitCachedFormulas: rng.next() < 0.35,
    currencyFmt,
    percentFmt,
    bracketFmt,
    dateFmt,
    rows,
    summaryStaticLabel: words.summaryStaticLabel,
    summaryStaticAmount: 5_400 + randInt(10, 490),
    hiddenMarker: `${words.hiddenMarker}_${randInt(100, 999)}`,
    hiddenFigure: 9_100 + randInt(11, 88),
    extraMarker: `${words.extraMarker}_${randInt(100, 999)}`,
    extraFigure: 3_200 + randInt(11, 88),
  };
}

/** Builds a valid `.xlsx` package and exact ground-truth expectations from `model`. */
export function buildLifeBook(model: LifeModel): BuiltLifeBook {
  const words = LABELS[model.language];
  const strings: string[] = [];
  const addString = (s: string) => {
    strings.push(`<si><t xml:space="preserve">${escapeXml(s)}</t></si>`);
    return strings.length - 1;
  };
  const codes = [model.currencyFmt, model.percentFmt, model.bracketFmt, model.dateFmt];
  const styleIdx = (code: string) => codes.indexOf(code) + 1;
  const shownNum = (val: number, code: string) => formatNumber(val, code, model.date1904);

  const visibleCells: ExpectedCell[] = [];
  const hiddenCells: ExpectedCell[] = [];
  const hiddenSheets: string[] = [];
  const hiddenRowsBySheet: Record<string, number[]> = {};
  const hiddenColsBySheet: Record<string, number[]> = {};

  const record = (isHiddenSheet: boolean, cell: ExpectedCell) => {
    (isHiddenSheet ? hiddenCells : visibleCells).push(cell);
  };

  // --- Detail sheet ---
  const detailRowsXml: string[] = [];
  const detailHiddenRows: number[] = [];
  const lastVisibleCol = model.hasDateCol ? 5 : 4;
  const hiddenColIndex = lastVisibleCol + 1;
  hiddenColsBySheet[model.detailName] = [hiddenColIndex];

  const textCell = (row: number, col: number, value: string, hiddenRow = false) => {
    const ref = `${columnName(col)}${row}`;
    record(false, {
      sheet: model.detailName,
      row,
      column: col,
      shown: value,
      ...(hiddenRow && { hiddenRow: true }),
    });
    return `<c r="${ref}" t="s"><v>${addString(value)}</v></c>`;
  };

  const numCell = (
    sheet: string,
    isHiddenSheet: boolean,
    row: number,
    col: number,
    val: number,
    code: string,
    opts: { formula?: string; omitValue?: boolean; hiddenRow?: boolean; hiddenCol?: boolean } = {},
  ) => {
    const ref = `${columnName(col)}${row}`;
    const shown = shownNum(val, code);
    record(isHiddenSheet, {
      sheet,
      row,
      column: col,
      shown,
      ...(opts.hiddenRow && { hiddenRow: true }),
      ...(opts.hiddenCol && { hiddenCol: true }),
      ...(opts.omitValue && { worked: true }),
    });
    const s = code ? ` s="${styleIdx(code)}"` : "";
    const f = opts.formula ? `<f>${escapeXml(opts.formula)}</f>` : "";
    const v = opts.omitValue ? "" : `<v>${val}</v>`;
    return `<c r="${ref}"${s}>${f}${v}</c>`;
  };

  // Row 1: merged title; Row 2: unit; Row 3: empty row; Row 4: group headers; Row 5: leaf headers.
  detailRowsXml.push(`<row r="1">${textCell(1, 0, words.title)}</row>`);
  detailRowsXml.push(`<row r="2">${textCell(2, 0, words.unit)}</row>`);
  detailRowsXml.push(
    `<row r="4">${textCell(4, 1, words.groupLeft)}${textCell(4, 4, words.groupRight)}</row>`,
  );
  const leafHeaders = model.hasDateCol
    ? words.headers
    : [
        words.headers[0],
        words.headers[1],
        words.headers[2],
        words.headers[3],
        words.headers[5],
        words.headers[6],
      ];
  detailRowsXml.push(
    `<row r="5">${leafHeaders
      .map((h, c) => {
        const ref = `${columnName(c)}5`;
        record(false, {
          sheet: model.detailName,
          row: 5,
          column: c,
          shown: h,
          ...(c === hiddenColIndex && { hiddenCol: true }),
        });
        return `<c r="${ref}" t="s"><v>${addString(h)}</v></c>`;
      })
      .join("")}</row>`,
  );

  const firstDataRow = 6;
  const chartCategories: string[] = [];
  const chartValues: number[] = [];
  let sumAmount = 0;

  model.rows.forEach((r, idx) => {
    const rowNum = firstDataRow + idx;
    sumAmount += r.amount;
    if (r.hiddenRow) detailHiddenRows.push(rowNum);
    else {
      chartCategories.push(r.label);
      chartValues.push(r.amount);
    }
    const cells: string[] = [
      textCell(rowNum, 0, r.label, r.hiddenRow),
      numCell(model.detailName, false, rowNum, 1, r.amount, model.currencyFmt, {
        hiddenRow: r.hiddenRow,
      }),
      numCell(model.detailName, false, rowNum, 2, r.rate, model.percentFmt, {
        hiddenRow: r.hiddenRow,
      }),
      numCell(model.detailName, false, rowNum, 3, r.variance, model.bracketFmt, {
        hiddenRow: r.hiddenRow,
      }),
    ];
    let nextCol = 4;
    if (model.hasDateCol) {
      cells.push(
        numCell(model.detailName, false, rowNum, nextCol, r.dateSerial, model.dateFmt, {
          hiddenRow: r.hiddenRow,
        }),
      );
      nextCol++;
    }
    // Number kept as text (leading zero / phone / long ID).
    cells.push(textCell(rowNum, nextCol, r.code, r.hiddenRow));
    nextCol++;
    // Hidden column value.
    cells.push(
      numCell(model.detailName, false, rowNum, nextCol, r.hiddenColVal, "", {
        hiddenRow: r.hiddenRow,
        hiddenCol: true,
      }),
    );
    detailRowsXml.push(
      `<row r="${rowNum}"${r.hiddenRow ? ' hidden="1"' : ""}>${cells.join("")}</row>`,
    );
  });

  const lastDataRow = firstDataRow + model.rows.length - 1;
  const totalRow = lastDataRow + 1;
  const sumFormula = `SUM(B${firstDataRow}:B${lastDataRow})`;
  detailRowsXml.push(
    `<row r="${totalRow}">${textCell(totalRow, 0, words.total)}${numCell(
      model.detailName,
      false,
      totalRow,
      1,
      sumAmount,
      model.currencyFmt,
      { formula: sumFormula, omitValue: model.omitCachedFormulas },
    )}</row>`,
  );

  hiddenRowsBySheet[model.detailName] = detailHiddenRows;
  const merges = [
    `A1:${columnName(lastVisibleCol)}1`,
    "B4:D4",
    ...(model.hasDateCol ? ["E4:F4"] : []),
  ];
  const detailXml =
    `<sheetFormatPr defaultColWidth="18" defaultRowHeight="15"/>` +
    `<cols><col min="${hiddenColIndex + 1}" max="${hiddenColIndex + 1}" width="0" hidden="1" customWidth="1"/></cols>` +
    `<sheetData>${detailRowsXml.join("")}</sheetData>` +
    `<mergeCells>${merges.map((m) => `<mergeCell ref="${m}"/>`).join("")}</mergeCells>` +
    `<drawing r:id="rId1"/>`;

  // --- Summary sheet (cross-sheet formulas) ---
  const qDetail = quoteSheet(model.detailName);
  const mutableIdx = 0;
  // On long Detail sheets, pick a row near the unit-1/unit-2 boundary (r54) so inserting rows shifts it across units.
  const stableId = model.longDetail ? "r54" : "r3";
  const stableIdx = model.rows.findIndex((r) => r.id === stableId);
  const mutableRow = firstDataRow + mutableIdx;
  const stableRow = firstDataRow + (stableIdx >= 0 ? stableIdx : model.rows.length - 1);
  const mutableEntry = model.rows[mutableIdx];
  const stableEntry = model.rows[stableIdx >= 0 ? stableIdx : model.rows.length - 1];
  const dateEntry = model.rows[1];
  if (!mutableEntry || !stableEntry || !dateEntry) {
    throw new Error("Expected at least 2 rows in LifeModel.");
  }

  const sumTextCell = (sheet: string, isHidden: boolean, row: number, col: number, val: string) => {
    record(isHidden, { sheet, row, column: col, shown: val });
    return `<c r="${columnName(col)}${row}" t="s"><v>${addString(val)}</v></c>`;
  };
  const summaryRowsXml = [
    `<row r="1">${sumTextCell(model.summaryName, false, 1, 0, words.summaryTitle)}</row>`,
    `<row r="3">${sumTextCell(model.summaryName, false, 3, 0, words.summaryHead[0])}${sumTextCell(model.summaryName, false, 3, 1, words.summaryHead[1])}</row>`,
    `<row r="4">${sumTextCell(model.summaryName, false, 4, 0, words.summaryTotalLabel)}${numCell(
      model.summaryName,
      false,
      4,
      1,
      sumAmount,
      model.currencyFmt,
      {
        formula: `SUM(${qDetail}!B${firstDataRow}:B${lastDataRow})`,
        omitValue: model.omitCachedFormulas,
      },
    )}</row>`,
    `<row r="5">${sumTextCell(model.summaryName, false, 5, 0, words.summaryFirstLabel)}${numCell(
      model.summaryName,
      false,
      5,
      1,
      mutableEntry.amount,
      model.currencyFmt,
      { formula: `${qDetail}!B${mutableRow}`, omitValue: model.omitCachedFormulas },
    )}</row>`,
    `<row r="6">${sumTextCell(model.summaryName, false, 6, 0, model.summaryStaticLabel)}${numCell(
      model.summaryName,
      false,
      6,
      1,
      model.summaryStaticAmount,
      model.currencyFmt,
    )}</row>`,
  ];
  const summaryXml = `<sheetFormatPr defaultColWidth="18" defaultRowHeight="15"/><sheetData>${summaryRowsXml.join("")}</sheetData>`;

  // --- Hidden sheet ---
  hiddenSheets.push(model.hiddenName);
  const hiddenRowsXml = [
    `<row r="1">${sumTextCell(model.hiddenName, true, 1, 0, words.hiddenHead[0])}${sumTextCell(model.hiddenName, true, 1, 1, words.hiddenHead[1])}</row>`,
    `<row r="2">${sumTextCell(model.hiddenName, true, 2, 0, model.hiddenMarker)}${numCell(model.hiddenName, true, 2, 1, model.hiddenFigure, model.currencyFmt)}</row>`,
  ];
  const hiddenXml = `<sheetFormatPr defaultColWidth="18" defaultRowHeight="15"/><sheetData>${hiddenRowsXml.join("")}</sheetData>`;

  // --- Extra sheet (visible initially; may become hidden) ---
  if (model.extraHidden) hiddenSheets.push(model.extraName);
  const extraRowsXml = [
    `<row r="1">${sumTextCell(model.extraName, model.extraHidden, 1, 0, words.extraHead[0])}${sumTextCell(model.extraName, model.extraHidden, 1, 1, words.extraHead[1])}</row>`,
    `<row r="2">${sumTextCell(model.extraName, model.extraHidden, 2, 0, model.extraMarker)}${numCell(model.extraName, model.extraHidden, 2, 1, model.extraFigure, model.currencyFmt)}</row>`,
  ];
  const extraXml = `<sheetFormatPr defaultColWidth="18" defaultRowHeight="15"/><sheetData>${extraRowsXml.join("")}</sheetData>`;

  // --- Optional new hidden scratch sheet ---
  let scratchSheet: RawSheet | null = null;
  if (model.scratchHiddenName) {
    hiddenSheets.push(model.scratchHiddenName);
    const sXml = `<sheetFormatPr defaultColWidth="18" defaultRowHeight="15"/><sheetData><row r="1">${sumTextCell(model.scratchHiddenName, true, 1, 0, "ScratchNote")}<c r="B1"><v>777</v></c></row></sheetData>`;
    record(true, { sheet: model.scratchHiddenName, row: 1, column: 1, shown: "777" });
    scratchSheet = { name: model.scratchHiddenName, xml: sXml, state: "hidden" };
  }

  const sheetMap: Record<string, RawSheet> = {
    detail: {
      name: model.detailName,
      xml: detailXml,
      rels: rel("rId1", "drawing", "../drawings/drawing1.xml"),
    },
    summary: { name: model.summaryName, xml: summaryXml },
    hidden: { name: model.hiddenName, xml: hiddenXml, state: model.hiddenState },
    extra: {
      name: model.extraName,
      xml: extraXml,
      ...(model.extraHidden && { state: "hidden" as const }),
    },
    ...(scratchSheet ? { scratch: scratchSheet } : {}),
  };

  const orderedSheets = model.order
    .map((key) => sheetMap[key])
    .filter((each): each is RawSheet => each !== undefined);

  const bytes = xlsxPackage({
    sheets: orderedSheets,
    styles:
      `<numFmts count="${codes.length}">` +
      codes
        .map((code, at) => `<numFmt numFmtId="${164 + at}" formatCode="${escapeXml(code)}"/>`)
        .join("") +
      `</numFmts><cellXfs count="${codes.length + 1}"><xf numFmtId="0"/>` +
      codes.map((_, at) => `<xf numFmtId="${164 + at}" applyNumberFormat="1"/>`).join("") +
      `</cellXfs>`,
    sharedStrings: strings,
    ...(model.date1904 ? { date1904: true } : {}),
    parts: [
      { name: "xl/drawings/drawing1.xml", data: chartDrawingXml() },
      {
        name: "xl/drawings/_rels/drawing1.xml.rels",
        data: relsXml(rel("rId1", "chart", "../charts/chart1.xml")),
      },
      {
        name: "xl/charts/chart1.xml",
        data: chartXmlOf(model.detailName, firstDataRow, lastDataRow),
      },
    ],
  });

  return {
    bytes,
    model,
    visibleCells,
    hiddenCells,
    hiddenSheets,
    hiddenRowsBySheet,
    hiddenColsBySheet,
    chart: { sheet: model.detailName, categories: chartCategories, values: chartValues },
    places: {
      mutableRow,
      mutableLabel: mutableEntry.label,
      mutableShown: shownNum(mutableEntry.amount, model.currencyFmt),
      mutableAmount: mutableEntry.amount,
      stableRow,
      stableLabel: stableEntry.label,
      stableShown: shownNum(stableEntry.amount, model.currencyFmt),
      totalRow,
      totalShown: shownNum(sumAmount, model.currencyFmt),
      dateRow: firstDataRow + 1,
      dateShown: shownNum(dateEntry.dateSerial, model.dateFmt),
      summaryTotalRow: 4,
      summaryTotalShown: shownNum(sumAmount, model.currencyFmt),
      summaryStaticRow: 6,
      summaryStaticShown: shownNum(model.summaryStaticAmount, model.currencyFmt),
      extraRow: 2,
      extraShown: shownNum(model.extraFigure, model.currencyFmt),
    },
  };
}

/** Applies one or more Excel-style mutations to `model`, returning the updated model. */
export function mutateLifeModel(
  model: LifeModel,
  mutations: readonly MutationKind[],
  rng: Random,
): LifeModel {
  const words = LABELS[model.language];
  const next: LifeModel = {
    ...model,
    order: [...model.order],
    rows: model.rows.map((r) => ({ ...r })),
  };
  for (const kind of mutations) {
    if (kind === "figure-corrected") {
      const target = next.rows[0];
      if (target) {
        const delta = 415 + Math.floor(rng.next() * 350);
        target.amount = Number((target.amount + delta).toFixed(2));
      }
    } else if (kind === "row-added-middle") {
      // Insert above the stable row; on longDetail insert 6 rows so r54 crosses the unit boundary.
      const stableId = next.longDetail ? "r54" : "r3";
      const at = Math.max(
        1,
        next.rows.findIndex((r) => r.id === stableId),
      );
      const insertCount = next.longDetail ? 6 : 1;
      for (let k = 0; k < insertCount; k++) {
        const amount = next.currencyFmt.includes(".00") ? 2_890.5 + k : 2_890 + k;
        next.rows.splice(at + k, 0, {
          id: `inserted-${k}`,
          label: insertCount > 1 ? `${words.insertedItem} ${k + 1}` : words.insertedItem,
          amount,
          rate: 0.1125,
          variance: -245,
          dateSerial: next.date1904 ? 44_710 : 46_180,
          code: "009912",
          hiddenColVal: 9_999,
          hiddenRow: false,
        });
      }
    } else if (kind === "column-removed") {
      next.hasDateCol = false;
    } else if (kind === "sheet-renamed") {
      next.detailName = words.detailRenamed;
    } else if (kind === "sheet-moved") {
      // Move Summary before Detail.
      const d = next.order.indexOf("detail");
      const s = next.order.indexOf("summary");
      if (d >= 0 && s >= 0) {
        next.order[d] = "summary";
        next.order[s] = "detail";
      }
    } else if (kind === "sheet-hidden") {
      next.extraHidden = true;
    } else if (kind === "new-hidden-sheet") {
      next.scratchHiddenName = words.scratchName;
      if (!next.order.includes("scratch")) next.order.push("scratch");
    }
  }
  return next;
}
