/**
 * Deterministic code-generated workbook + source Document fixtures for the `workbook-check`
 * live-eval shape (#4232): 100 and 500 typed numeric cells in English and Simplified Chinese,
 * with known ground-truth faults of all four kinds (`wrong-figure`, `neighbour-row`,
 * `wrong-unit`, `not-in-docs`).
 */
import { columnLetters, WorkbookBuilder } from "../../tests/helpers/financeWorkbooks";
import type { FixtureDocument, PromptLang } from "./fixtures";

export type WorkbookCellCount = 100 | 500;

export const DEFAULT_WORKBOOK_COLS = 4;

export type WorkbookFaultKind =
  | "supported"
  | "wrong-figure"
  | "neighbour-row"
  | "wrong-unit"
  | "not-in-docs";

export const WORKBOOK_FAULT_KINDS: readonly WorkbookFaultKind[] = [
  "supported",
  "wrong-figure",
  "neighbour-row",
  "wrong-unit",
  "not-in-docs",
];

export type MetricColumn = "revenue" | "cargo" | "berths" | "crew";

export interface WorkbookCellTruth {
  readonly cell: string;
  readonly rowLabel: string;
  readonly terminalCode: string;
  readonly column: MetricColumn | string;
  readonly columnHeader: string;
  readonly workbookValue: number;
  readonly documentValue: number | null;
  readonly faultKind: WorkbookFaultKind;
  readonly expectedState: "supported" | "contradicted" | "unsupported";
  readonly isCorrection?: boolean;
}

export interface WorkbookCheckFixture {
  readonly cellCount: WorkbookCellCount;
  readonly cols: number;
  readonly lang: PromptLang;
  readonly folderName: string;
  readonly workbookFilename: string;
  readonly workbookBytes: Uint8Array;
  readonly dataSheetName: string;
  readonly coverSheetName: string;
  readonly documents: readonly FixtureDocument[];
  readonly cells: readonly WorkbookCellTruth[];
}

const QUAYS_EN = [
  "Alder",
  "Birch",
  "Cedar",
  "Dover",
  "Elm",
  "Falmouth",
  "Gannet",
  "Harwich",
  "Iona",
  "Jarrow",
  "Kestrel",
  "Lark",
  "Mersey",
  "Nairn",
  "Oban",
  "Poole",
  "Quayside",
  "Rye",
  "Solent",
  "Tyne",
  "Usk",
  "Vane",
  "Whitby",
  "Yarmouth",
  "Zetland",
];

const QUAYS_ZH = [
  "赤杨",
  "白桦",
  "雪松",
  "多佛",
  "榆木",
  "法尔",
  "塘鹅",
  "哈维奇",
  "艾奥娜",
  "贾罗",
  "红隼",
  "云雀",
  "默西",
  "奈恩",
  "奥本",
  "普尔",
  "泊岸",
  "莱伊",
  "索伦特",
  "泰恩",
  "阿斯克",
  "风标",
  "惠特比",
  "雅茅斯",
  "设得兰",
];

interface RowMetrics {
  readonly code: string;
  readonly label: string;
  readonly revenue: number;
  readonly cargo: number;
  readonly berths: number;
  readonly crew: number;
}

function terminalCode(index: number): string {
  return `T${String(index + 1).padStart(3, "0")}`;
}

function rowLabelFor(index: number, lang: PromptLang): string {
  const code = terminalCode(index);
  const pool = lang === "zh" ? QUAYS_ZH : QUAYS_EN;
  const quay = pool[index % pool.length] ?? "Alder";
  const sector = Math.floor(index / pool.length) + 1;
  if (lang === "zh") {
    return sector === 1 ? `${code}号码头（${quay}泊区）` : `${code}号码头（${quay}${sector}区）`;
  }
  return sector === 1
    ? `Terminal ${code} (${quay} Quay)`
    : `Terminal ${code} (${quay} Sector ${sector})`;
}

/** Deterministic, strictly distinct metrics across adjacent rows so neighbour-row faults never tie. */
function baseMetrics(index: number, lang: PromptLang): RowMetrics {
  const n = index + 1;
  const revenue = Number((12 + n * 1.3 + ((n * 7) % 11) * 0.1).toFixed(1));
  const cargo = 180 + n * 17 + ((n * 13) % 9);
  const berths = 4 + ((n * 3) % 19) + Math.floor(n / 19);
  const crew = 65 + n * 7 + ((n * 5) % 11);
  return {
    code: terminalCode(index),
    label: rowLabelFor(index, lang),
    revenue,
    cargo,
    berths,
    crew,
  };
}

/**
 * Assigns exactly 5 faults of each kind per 25 rows (20% total fault rate, spread evenly across
 * every 5-row block so early, middle, and late pages all contain all four fault kinds):
 * - row % 5 === 0 -> wrong-figure (cycles across revenue, cargo, berths, crew)
 * - row % 5 === 1 -> neighbour-row (uses adjacent row's value on revenue/cargo/berths/crew)
 * - row % 5 === 2 -> wrong-unit (1000x unit mismatch on revenue or cargo)
 * - row % 5 === 3 -> not-in-docs (metric omitted from source Document)
 * - row % 5 === 4 -> all 4 cells supported
 */
function faultForCell(rowIndex: number, col: MetricColumn): { kind: WorkbookFaultKind } {
  const block = Math.floor(rowIndex / 5);
  const slot = rowIndex % 5;
  const cols: readonly MetricColumn[] = ["revenue", "cargo", "berths", "crew"];
  if (slot === 0 && col === cols[block % 4]) return { kind: "wrong-figure" };
  if (slot === 1 && col === cols[(block + 1) % 4]) return { kind: "neighbour-row" };
  if (slot === 2 && col === (block % 2 === 0 ? "revenue" : "cargo")) return { kind: "wrong-unit" };
  if (slot === 3 && col === cols[(block + 2) % 4]) return { kind: "not-in-docs" };
  return { kind: "supported" };
}

function wrongFigureOf(col: MetricColumn, truth: number): number {
  switch (col) {
    case "revenue":
      return Number((truth + 9.4).toFixed(1));
    case "cargo":
      return truth + 115;
    case "berths":
      return truth + 5;
    case "crew":
      return truth + 43;
  }
}

function expectedStateOf(kind: WorkbookFaultKind): WorkbookCellTruth["expectedState"] {
  if (kind === "supported") return "supported";
  if (kind === "not-in-docs") return "unsupported";
  return "contradicted";
}

function formatTerminalSentence(
  row: RowMetrics,
  omitted: MetricColumn | null,
  lang: PromptLang,
): string {
  if (lang === "zh") {
    const parts: string[] = [];
    if (omitted !== "revenue") parts.push(`营收为${row.revenue}百万美元`);
    if (omitted !== "cargo") parts.push(`货运量为${row.cargo}千吨`);
    if (omitted !== "berths") parts.push(`在用泊位为${row.berths}个`);
    if (omitted !== "crew") parts.push(`配员为${row.crew}人`);
    return `${row.label}：2026年${parts.join("，")}。`;
  }
  const parts: string[] = [];
  if (omitted !== "revenue") parts.push(`revenue was $${row.revenue} million`);
  if (omitted !== "cargo") parts.push(`cargo throughput was ${row.cargo} thousand metric tons`);
  if (omitted !== "berths") parts.push(`active berths numbered ${row.berths}`);
  if (omitted !== "crew") parts.push(`assigned crew totaled ${row.crew}`);
  return `${row.label}: in 2026, ${parts.join(", ")}.`;
}

function extraMetricValue(rowIndex: number, metricNumber: number): number {
  return 100 + (rowIndex + 1) * 13 + metricNumber * 7 + ((rowIndex * 3 + metricNumber * 5) % 11);
}

/**
 * What names the corrected cells ahead of their corrections, far enough apart to be Passages of
 * their own: a search ranks these higher, and the correction must still reach the check (#4232).
 */
function mentionsBefore(
  cells: readonly { label: string; header: string }[],
  lang: PromptLang,
): string[] {
  const zh = lang === "zh";
  const records = zh
    ? (label: string, header: string) =>
        `审计组查阅了${label}的${header}记录；${label}的${header}由码头办公室登记，${label}的${header}档案齐全。`
    : (label: string, header: string) =>
        `The auditors read the ${header} records of ${label}; the ${header} of ${label} is kept by its office, and the ${header} files of ${label} were complete.`;
  const method = zh
    ? "本次审计遵循通行准则，抽样方法、访谈安排与资料保管方式在各处一致，本段不涉及任何具体地点，也不包含任何数字，仅供读者了解背景。"
    : "The audit followed the usual standards; sampling, interviews and the keeping of papers were the same everywhere, and this paragraph concerns no one place and holds no figures.";
  return cells.flatMap(({ label, header }) => [
    records(label, header),
    ...Array.from({ length: 12 }, () => method),
  ]);
}

function buildWideWorkbookCheckFixture(
  cellCount: WorkbookCellCount,
  lang: PromptLang,
  cols: number,
): WorkbookCheckFixture {
  const rowCount = Math.max(5, Math.ceil(cellCount / cols));
  const rows: RowMetrics[] = Array.from({ length: rowCount }, (_, i) => {
    const base = baseMetrics(i, lang);
    return {
      ...base,
      label: lang === "zh" ? `${base.code}港` : `Terminal ${base.code}`,
    };
  });

  const coverSheetName = lang === "zh" ? "单位说明" : "Cover_Units";
  const dataSheetName = lang === "zh" ? "码头明细" : "Terminal_Schedule";
  const classicHeaders =
    lang === "zh"
      ? {
          terminal: "码头",
          revenue: "营收",
          cargo: "货运量",
          berths: "泊位数",
          crew: "船员数",
        }
      : {
          terminal: "Terminal",
          revenue: "Revenue",
          cargo: "Cargo",
          berths: "Berths",
          crew: "Crew",
        };
  const classicCols: readonly { col: MetricColumn; header: string }[] = [
    { col: "revenue", header: classicHeaders.revenue },
    { col: "cargo", header: classicHeaders.cargo },
    { col: "berths", header: classicHeaders.berths },
    { col: "crew", header: classicHeaders.crew },
  ];
  const colDefs: { col: string; letter: string; header: string; extraNum: number | null }[] = [];
  for (let c = 0; c < cols; c += 1) {
    const letter = columnLetters(c + 1);
    const classic = classicCols[c];
    if (classic) {
      colDefs.push({ col: classic.col, letter, header: classic.header, extraNum: null });
    } else {
      const k = c + 1;
      colDefs.push({
        col: `m${k}`,
        letter,
        header: lang === "zh" ? `指标${k}` : `M${k}`,
        extraNum: k,
      });
    }
  }

  const wb = new WorkbookBuilder();
  wb.sheet(coverSheetName)
    .text(
      "A1",
      lang === "zh"
        ? `北风港务区域码头运营明细表 2026（${rowCount * cols}项，${cols}列）`
        : `Northwind Regional Terminal Schedule 2026 (${rowCount * cols} cells, ${cols} cols)`,
    )
    .text(
      "A2",
      lang === "zh"
        ? `单位：营收为百万美元；货运量为千吨；泊位数为个；船员数为人${cols > 4 ? `；指标5至指标${cols}为指数点` : ""}。`
        : `Units: Revenue in USD millions; Cargo in thousand metric tons; Berths in count; Crew in headcount${cols > 4 ? `; M5 to M${cols} in index points` : ""}.`,
    );

  const sheet = wb.sheet(dataSheetName).text("A1", classicHeaders.terminal);
  for (const def of colDefs) {
    sheet.text(`${def.letter}1`, def.header);
  }

  const metricVal = (rowIndex: number, def: (typeof colDefs)[number]): number => {
    const row = rows[rowIndex];
    if (!row) return 0;
    if (def.extraNum !== null) return extraMetricValue(rowIndex, def.extraNum);
    return row[def.col as MetricColumn];
  };

  const cells: WorkbookCellTruth[] = [];
  const omittedByRow: Set<string>[] = [];
  const correctionLines: string[] = [];
  const correctedCells: { label: string; header: string }[] = [];

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (!row) continue;
    const excelRow = i + 2;
    sheet.text(`A${excelRow}`, row.label);
    const omitted = new Set<string>();
    const block = Math.floor(i / 5);
    const slot = i % 5;
    const classicCount = Math.min(4, cols);
    const extraCount = Math.max(0, cols - 4);
    const extraIndex = (offset: number) =>
      extraCount > 0 ? 4 + ((block * 5 + offset) % extraCount) : -1;

    for (let c = 0; c < colDefs.length; c += 1) {
      const def = colDefs[c];
      if (!def) continue;
      const trueVal = metricVal(i, def);
      let kind: WorkbookFaultKind = "supported";
      let isCorrection = false;

      if (slot === 0 && c === block % classicCount) kind = "wrong-figure";
      else if (slot === 0 && c === extraIndex(0)) {
        kind = "wrong-figure";
        isCorrection = true;
      } else if (slot === 1 && (c === (block + 1) % classicCount || c === extraIndex(1))) {
        kind = "neighbour-row";
      } else if (slot === 2 && c === (block % 2 === 0 ? 0 : Math.min(1, cols - 1))) {
        kind = "wrong-unit";
      } else if (slot === 2 && c === extraIndex(2)) {
        kind = "wrong-figure";
        isCorrection = true;
      } else if (slot === 3 && (c === (block + 2) % classicCount || c === extraIndex(3))) {
        kind = "not-in-docs";
      }

      let workbookValue = trueVal;
      let documentValue: number | null = trueVal;

      if (isCorrection) {
        const correctedVal = trueVal + (slot === 0 ? 77 : 83);
        workbookValue = trueVal;
        documentValue = correctedVal;
        correctedCells.push({ label: row.label, header: def.header });
        correctionLines.push(
          lang === "zh"
            ? `${row.label}：审计更正（${def.header}）——更正为${correctedVal}（替代原台账数值）。`
            : `${row.label}: post-audit correction for ${def.header} — restated to ${correctedVal} (supersedes the earlier ledger figure).`,
        );
      } else if (kind === "wrong-figure") {
        workbookValue =
          def.extraNum !== null ? trueVal + 37 : wrongFigureOf(def.col as MetricColumn, trueVal);
      } else if (kind === "neighbour-row") {
        const neighbourIdx = i + 1 < rows.length ? i + 1 : i - 1;
        const neighbourVal = neighbourIdx >= 0 ? metricVal(neighbourIdx, def) : trueVal + 29;
        workbookValue = neighbourVal !== trueVal ? neighbourVal : trueVal + 29;
      } else if (kind === "wrong-unit") {
        workbookValue = Math.round(trueVal * 1000);
      } else if (kind === "not-in-docs") {
        omitted.add(def.col);
        documentValue = null;
        workbookValue = trueVal;
      }

      sheet.number(`${def.letter}${excelRow}`, workbookValue);
      cells.push({
        cell: `${dataSheetName}!${def.letter}${excelRow}`,
        rowLabel: row.label,
        terminalCode: row.code,
        column: def.col,
        columnHeader: def.header,
        workbookValue,
        documentValue,
        faultKind: kind,
        expectedState: expectedStateOf(kind),
        ...(isCorrection ? { isCorrection: true } : {}),
      });
    }
    omittedByRow.push(omitted);
  }

  const formatWideLine = (
    rowIndex: number,
    row: RowMetrics,
    omitted: ReadonlySet<string>,
  ): string => {
    const parts: string[] = [];
    for (const def of colDefs) {
      if (omitted.has(def.col)) continue;
      const val = metricVal(rowIndex, def);
      if (lang === "zh") {
        if (def.col === "revenue") parts.push(`营收为${val}百万美元`);
        else if (def.col === "cargo") parts.push(`货运量为${val}千吨`);
        else if (def.col === "berths") parts.push(`在用泊位为${val}个`);
        else if (def.col === "crew") parts.push(`配员为${val}人`);
        else parts.push(`${def.header}为${val}`);
      } else {
        if (def.col === "revenue") parts.push(`revenue was $${val} million`);
        else if (def.col === "cargo")
          parts.push(`cargo throughput was ${val} thousand metric tons`);
        else if (def.col === "berths") parts.push(`active berths numbered ${val}`);
        else if (def.col === "crew") parts.push(`assigned crew totaled ${val}`);
        else parts.push(`${def.header} was ${val}`);
      }
    }
    return lang === "zh"
      ? `${row.label}：2026年${parts.join("，")}。`
      : `${row.label}: in 2026, ${parts.join(", ")}.`;
  };

  const docsPerRegion = 25;
  const documents: FixtureDocument[] = [];
  for (let start = 0; start < rows.length; start += docsPerRegion) {
    const region = Math.floor(start / docsPerRegion) + 1;
    const slice = rows.slice(start, start + docsPerRegion);
    const filename =
      lang === "zh"
        ? `北风港务区域台账-第${region}辑-${cellCount}-${cols}列.md`
        : `Northwind-Terminal-Ledger-Region-${region}-${cellCount}-${cols}c.md`;
    const heading =
      lang === "zh"
        ? `# 北风港务 2026 年区域码头运营台账（第 ${region} 辑，${cols}列）`
        : `# Northwind Port Authority 2026 Regional Terminal Ledger (Part ${region}, ${cols} cols)`;
    const body = slice.map((row, offset) =>
      formatWideLine(start + offset, row, omittedByRow[start + offset] ?? new Set()),
    );
    documents.push({
      filename,
      content: `${heading}\n\n${body.join("\n\n")}\n`,
    });
  }
  if (correctionLines.length > 0) {
    // A wide row is there to measure how much one page holds, so its Documents stay short.
    const mentions = cols <= 10 ? mentionsBefore(correctedCells, lang) : [];
    documents.push({
      filename:
        lang === "zh"
          ? `北风港务审计更正-${cellCount}-${cols}列.md`
          : `Northwind-Audit-Corrections-${cellCount}-${cols}c.md`,
      content:
        (lang === "zh"
          ? "# 北风港务 2026 年审计更正说明"
          : "# Northwind Port Authority 2026 Audit Corrections") +
        `\n\n${[...mentions, ...correctionLines].join("\n\n")}\n`,
    });
  }

  return {
    cellCount,
    cols,
    lang,
    folderName:
      lang === "zh"
        ? `北风港务核对-${cellCount}-${cols}列`
        : `Northwind Workbook Check ${cellCount} (${cols} cols)`,
    workbookFilename:
      lang === "zh"
        ? `北风港务运营明细-${cellCount}-${cols}列.xlsx`
        : `Northwind-Terminal-Schedule-${cellCount}-${cols}c.xlsx`,
    workbookBytes: wb.xlsx(),
    dataSheetName,
    coverSheetName,
    documents,
    cells,
  };
}

export function buildWorkbookCheckFixture(
  cellCount: WorkbookCellCount,
  lang: PromptLang,
  cols: number = DEFAULT_WORKBOOK_COLS,
): WorkbookCheckFixture {
  if (cols !== DEFAULT_WORKBOOK_COLS) {
    return buildWideWorkbookCheckFixture(cellCount, lang, cols);
  }
  const rowCount = cellCount / 4;
  const rows: RowMetrics[] = Array.from({ length: rowCount }, (_, i) => baseMetrics(i, lang));

  const coverSheetName = lang === "zh" ? "单位说明" : "Cover_Units";
  const dataSheetName = lang === "zh" ? "码头明细" : "Terminal_Schedule";
  const headers =
    lang === "zh"
      ? {
          terminal: "码头",
          revenue: "营收",
          cargo: "货运量",
          berths: "泊位数",
          crew: "船员数",
        }
      : {
          terminal: "Terminal",
          revenue: "Revenue",
          cargo: "Cargo",
          berths: "Berths",
          crew: "Crew",
        };

  const wb = new WorkbookBuilder();
  wb.sheet(coverSheetName)
    .text(
      "A1",
      lang === "zh"
        ? `北风港务区域码头运营明细表 2026（${cellCount}项）`
        : `Northwind Regional Terminal Schedule 2026 (${cellCount} cells)`,
    )
    .text(
      "A2",
      lang === "zh"
        ? "单位：营收为百万美元；货运量为千吨；泊位数为个；船员数为人。"
        : "Units: Revenue in USD millions; Cargo in thousand metric tons; Berths in count; Crew in headcount.",
    );

  const sheet = wb
    .sheet(dataSheetName)
    .text("A1", headers.terminal)
    .text("B1", headers.revenue)
    .text("C1", headers.cargo)
    .text("D1", headers.berths)
    .text("E1", headers.crew);

  const cells: WorkbookCellTruth[] = [];
  const omittedByRow: (MetricColumn | null)[] = [];
  const colMeta: readonly { col: MetricColumn; letter: string; header: string }[] = [
    { col: "revenue", letter: "B", header: headers.revenue },
    { col: "cargo", letter: "C", header: headers.cargo },
    { col: "berths", letter: "D", header: headers.berths },
    { col: "crew", letter: "E", header: headers.crew },
  ];

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (!row) continue;
    const excelRow = i + 2;
    sheet.text(`A${excelRow}`, row.label);
    let omitted: MetricColumn | null = null;

    for (const { col, letter, header } of colMeta) {
      const { kind } = faultForCell(i, col);
      const trueVal = row[col];
      let workbookValue = trueVal;
      let documentValue: number | null = trueVal;

      if (kind === "wrong-figure") {
        workbookValue = wrongFigureOf(col, trueVal);
      } else if (kind === "neighbour-row") {
        const neighbour = rows[i + 1] ?? rows[i - 1];
        const neighbourVal = neighbour ? neighbour[col] : wrongFigureOf(col, trueVal);
        workbookValue = neighbourVal !== trueVal ? neighbourVal : wrongFigureOf(col, trueVal);
      } else if (kind === "wrong-unit") {
        workbookValue = Math.round(trueVal * 1000);
      } else if (kind === "not-in-docs") {
        omitted = col;
        documentValue = null;
        workbookValue = trueVal;
      }

      sheet.number(`${letter}${excelRow}`, workbookValue);
      cells.push({
        cell: `${dataSheetName}!${letter}${excelRow}`,
        rowLabel: row.label,
        terminalCode: row.code,
        column: col,
        columnHeader: header,
        workbookValue,
        documentValue,
        faultKind: kind,
        expectedState: expectedStateOf(kind),
      });
    }
    omittedByRow.push(omitted);
  }

  // Group 25 terminals per regional ledger Document (1 Document for 100 cells, 5 for 500 cells).
  const docsPerRegion = 25;
  const documents: FixtureDocument[] = [];
  for (let start = 0; start < rows.length; start += docsPerRegion) {
    const region = Math.floor(start / docsPerRegion) + 1;
    const slice = rows.slice(start, start + docsPerRegion);
    const filename =
      lang === "zh"
        ? `北风港务区域台账-第${region}辑-${cellCount}.md`
        : `Northwind-Terminal-Ledger-Region-${region}-${cellCount}.md`;
    const heading =
      lang === "zh"
        ? `# 北风港务 2026 年区域码头运营台账（第 ${region} 辑）`
        : `# Northwind Port Authority 2026 Regional Terminal Ledger (Part ${region})`;
    const body = slice.map((row, offset) =>
      formatTerminalSentence(row, omittedByRow[start + offset] ?? null, lang),
    );
    documents.push({
      filename,
      content: `${heading}\n\n${body.join("\n\n")}\n`,
    });
  }

  return {
    cellCount,
    cols: DEFAULT_WORKBOOK_COLS,
    lang,
    folderName:
      lang === "zh" ? `北风港务核对-${cellCount}` : `Northwind Workbook Check ${cellCount}`,
    workbookFilename:
      lang === "zh"
        ? `北风港务运营明细-${cellCount}.xlsx`
        : `Northwind-Terminal-Schedule-${cellCount}.xlsx`,
    workbookBytes: wb.xlsx(),
    dataSheetName,
    coverSheetName,
    documents,
    cells,
  };
}
