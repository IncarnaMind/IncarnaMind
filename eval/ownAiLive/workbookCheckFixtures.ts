/**
 * Deterministic code-generated workbook + source Document fixtures for the `workbook-check`
 * live-eval shape (#4232): 100 and 500 typed numeric cells in English and Simplified Chinese,
 * with known ground-truth faults of all four kinds (`wrong-figure`, `neighbour-row`,
 * `wrong-unit`, `not-in-docs`).
 */
import { WorkbookBuilder } from "../../tests/helpers/financeWorkbooks";
import type { FixtureDocument, PromptLang } from "./fixtures";

export type WorkbookCellCount = 100 | 500;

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
  readonly column: MetricColumn;
  readonly columnHeader: string;
  readonly workbookValue: number;
  readonly documentValue: number | null;
  readonly faultKind: WorkbookFaultKind;
  readonly expectedState: "supported" | "contradicted" | "unsupported";
}

export interface WorkbookCheckFixture {
  readonly cellCount: WorkbookCellCount;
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

export function buildWorkbookCheckFixture(
  cellCount: WorkbookCellCount,
  lang: PromptLang,
): WorkbookCheckFixture {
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
