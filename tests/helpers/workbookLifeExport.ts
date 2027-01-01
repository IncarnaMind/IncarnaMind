/**
 * Step (d) of the workbook whole-life walk: exercises every place the app writes an `.xlsx`
 * workbook (comparison export, figure schedule export, and direct `writeXlsx` + `figureCell`),
 * then checks the result with both the app's own `readWorkbook` reader and a plain XML read.
 * Asserts no figure, sign, date, leading zero or Chinese character changed, and that any text
 * starting with `=`, `+`, `-` or `@` stays text (never a formula `<f>`).
 */
import { readFile } from "node:fs/promises";
import { deflateRawSync } from "node:zlib";
import * as Y from "yjs";
import type { Core, Document } from "../../src/core";
import { createElement, type NodeJSON } from "../../src/core/answers/blocks";
import { figuresInMind } from "../../src/core/answers/checks/figureOccurrences";
import { textOf } from "../../src/core/answers/checks/readText";
import { markSentence } from "../../src/core/answers/checks/sentences";
import {
  type CalculatedFigure,
  type Citation,
  type ClaimCheckAttributes,
  COMPARISON_CELL_NODE,
  COMPARISON_ROW_NODE,
  COMPARISON_TABLE_NODE,
  type FigureCheckAttributes,
  type FigureInput,
  MIND_CONTENT_FIELD,
} from "../../src/core/api";
import { cellIndex } from "../../src/core/documents/formats/sheetLayout";
import { readWorkbook } from "../../src/core/documents/formats/xlsx";
import {
  child,
  descendants,
  parseXml,
  textOf as xmlTextOf,
} from "../../src/core/documents/formats/xml";
import { figureCell } from "../../src/core/exports/figureCells";
import { writeXlsx } from "../../src/core/exports/xlsx";
import { calculatedFigureNode } from "../../src/shared/calculatedFigures";
import { FORMULA_VERSION } from "../../src/shared/formula";
import { unzip } from "./docx";
import { connectToMind } from "./mindClient";
import { writeMind } from "./minds";
import { packageFaults } from "./sentPackage";
import type { Random } from "./sentWords";

const FORMULA_PREFIX_TEXTS = [
  "=SUM(A1:A3)",
  "=1+1",
  "+007",
  "+44 20 7946 0000",
  "+notes pending",
  "- see appendix",
  "-007",
  "@finance",
  "@SUM(A1:B2)",
] as const;

const LEADING_ZERO_CODES = ["00445790", "02139", "007", "000123"] as const;

const CHINESE_TEXTS = [
  "王丽（财务部）",
  "“重点项目”收入",
  "三季度汇总表",
  "港务费：见附注",
] as const;

const FIGURE_CASES = [
  { text: "$1.2m", num: 1_200_000 },
  { text: "(3,400)", num: -3_400 },
  { text: "(£12.3m)", num: -12_300_000 },
  { text: "12.5%", num: 0.125 },
  { text: "1.5亿元", num: 150_000_000 },
  { text: "-482.50", num: -482.5 },
] as const;

const DATE_CASES = [
  { text: "31 March 2026", iso: "2026-03-31" },
  { text: "2026-03-31", iso: "2026-03-31" },
  { text: "2026年3月31日", iso: "2026-03-31" },
] as const;

interface RawCell {
  ref: string;
  type: string;
  hasFormula: boolean;
  formula: string;
  text: string;
  rawValue: string;
}

/** Plain XML inspection of every worksheet cell in an `.xlsx` package. */
function readRawXmlCells(bytes: Uint8Array): {
  faults: string[];
  cells: RawCell[];
  sheets: string[];
} {
  const files = unzip(Buffer.from(bytes));
  const faults = packageFaults(files);
  const stringsXml = files.get("xl/sharedStrings.xml")?.toString("utf8");
  const sharedStrings = stringsXml
    ? descendants(parseXml(stringsXml), "si").map((si) =>
        descendants(si, "t")
          .map((t) => xmlTextOf(t))
          .join(""),
      )
    : [];
  const wbXml = files.get("xl/workbook.xml")?.toString("utf8") ?? "";
  const sheets = wbXml ? descendants(parseXml(wbXml), "sheet").map((s) => s.attrs.name ?? "") : [];
  const cells: RawCell[] = [];
  for (const [name, data] of files) {
    if (!/^xl\/worksheets\/sheet\d+\.xml$/.test(name)) continue;
    const root = parseXml(data.toString("utf8"));
    for (const c of descendants(root, "c")) {
      const f = child(c, "f");
      const v = child(c, "v");
      const is = child(c, "is");
      const type = c.attrs.t ?? "";
      const rawValue = v ? xmlTextOf(v) : "";
      const text =
        type === "s"
          ? (sharedStrings[Number(rawValue)] ?? "")
          : type === "inlineStr" && is
            ? descendants(is, "t")
                .map((t) => xmlTextOf(t))
                .join("")
            : rawValue;
      cells.push({
        ref: c.attrs.r ?? "",
        type,
        hasFormula: f !== undefined,
        formula: f ? xmlTextOf(f) : "",
        text,
        rawValue,
      });
    }
  }
  return { faults, cells, sheets };
}

function assertNoInjectionFormula(
  label: string,
  raw: RawCell[],
  texts: readonly string[],
): string[] {
  const faults: string[] = [];
  for (const expected of texts) {
    const match = raw.find((c) => c.text === expected);
    if (!match) {
      faults.push(`${label}: missing text ${JSON.stringify(expected)} in XML`);
      continue;
    }
    if (match.hasFormula) {
      faults.push(
        `${label}: ${JSON.stringify(expected)} at ${match.ref} became a formula <f>${match.formula}</f>`,
      );
    }
    if (match.type !== "s" && match.type !== "inlineStr") {
      faults.push(
        `${label}: ${JSON.stringify(expected)} at ${match.ref} has XML type ${JSON.stringify(match.type)}, not string`,
      );
    }
  }
  return faults;
}

const near = (a: number, b: number) => Math.abs(a - b) <= Math.abs(b) * 1e-9 + 1e-12;

/** Checks `core.saveComparisonExport`, `core.saveFigureScheduleExport`, and `writeXlsx`. */
export async function checkAllWorkbookExports(
  core: Core,
  doc: Document,
  language: "en" | "zh-CN",
  rng: Random,
): Promise<string[]> {
  const faults: string[] = [];
  const figCase = rng.pick(FIGURE_CASES);
  const dateCase = rng.pick(DATE_CASES);
  const leadCode = rng.pick(LEADING_ZERO_CODES);
  const zhText = rng.pick(CHINESE_TEXTS);
  const inject1 = rng.pick(FORMULA_PREFIX_TEXTS);
  const inject2 = rng.pick(FORMULA_PREFIX_TEXTS.filter((t) => t !== inject1));

  // --- 1. Comparison table export (`saveComparisonExport`) ---
  const compMind = await core.createMind({
    title: language === "zh-CN" ? "对比表导出" : "Comparison Export",
  });
  const compClient = await connectToMind(core, compMind.id);
  const tableId = crypto.randomUUID();
  const qIds = ["q-fig", "q-date", "q-code", "q-inj1", "q-inj2", "q-zh"] as const;
  const answers = [figCase.text, dateCase.text, leadCode, inject1, inject2, zhText];
  const docId = doc.id;
  compClient.doc.transact(() => {
    const blocks = compClient.doc.getXmlFragment(MIND_CONTENT_FIELD);
    const table: NodeJSON = {
      type: COMPARISON_TABLE_NODE,
      attrs: {
        id: tableId,
        title: language === "zh-CN" ? "收入对比：2026" : "Revenue & Margin 2026",
        questions: qIds.map((id, i) => ({
          id,
          text:
            language === "zh-CN"
              ? ["金额", "日期", "编号", "公式文本", "符号文本", "中文备注"][i]
              : ["Amount", "Date", "Code", "Formula text", "Prefix text", "Chinese note"][i],
        })),
        providerId: "ollama",
        modelId: "local-model",
      },
      content: [
        {
          type: COMPARISON_ROW_NODE,
          attrs: { documentId: docId, documentName: doc.name },
          content: qIds.map((questionId, i) => ({
            type: COMPARISON_CELL_NODE,
            attrs: { questionId, status: "done" },
            content: [
              {
                type: "paragraph",
                attrs: { id: crypto.randomUUID() },
                content: [{ type: "text", text: answers[i] ?? "" }],
              },
            ],
          })),
        },
      ],
    };
    blocks.push([createElement(table)]);
  });
  await compClient.settled();
  const compSaved = await core.saveComparisonExport({ mindId: compMind.id, tableId });
  if (compSaved.status !== "saved") {
    faults.push(`(d) comparison export failed: ${compSaved.status}`);
  } else {
    const bytes = new Uint8Array(await readFile(compSaved.file.path));
    const raw = readRawXmlCells(bytes);
    for (const f of raw.faults) faults.push(`(d) comparison package: ${f}`);
    faults.push(
      ...assertNoInjectionFormula("(d) comparison", raw.cells, [
        inject1,
        inject2,
        leadCode,
        zhText,
      ]),
    );
    const { sheets } = await readWorkbook(bytes, undefined, {});
    const tableSheet = sheets[0];
    if (!tableSheet) {
      faults.push("(d) comparison: readWorkbook returned no sheets");
    } else {
      const at = (col: number) => {
        const cell = tableSheet.cells.find((c) => c.row === 2 && c.column === col);
        return {
          shown: tableSheet.layout?.shown.get(cellIndex(2, col))?.text ?? cell?.value ?? "",
          numeric: cell?.numeric ?? false,
          raw: cell?.raw,
          value: cell?.value ?? "",
        };
      };
      const figRead = at(1);
      if (!figRead.numeric || figRead.raw === undefined || !near(figRead.raw, figCase.num)) {
        faults.push(
          `(d) comparison figure ${figCase.text}: read numeric=${figRead.numeric} raw=${figRead.raw} shown=${figRead.shown}`,
        );
      }
      const dateRead = at(2);
      if (!dateRead.numeric || dateRead.value !== dateCase.iso) {
        faults.push(
          `(d) comparison date ${dateCase.text}: read numeric=${dateRead.numeric} value=${dateRead.value} shown=${dateRead.shown}`,
        );
      }
      if (at(3).shown !== leadCode || at(3).numeric) {
        faults.push(
          `(d) comparison leading zero ${leadCode}: read shown=${JSON.stringify(at(3).shown)} numeric=${at(3).numeric}`,
        );
      }
      if (at(4).shown !== inject1) {
        faults.push(
          `(d) comparison prefix text ${JSON.stringify(inject1)}: read ${JSON.stringify(at(4).shown)}`,
        );
      }
      if (at(5).shown !== inject2) {
        faults.push(
          `(d) comparison prefix text ${JSON.stringify(inject2)}: read ${JSON.stringify(at(5).shown)}`,
        );
      }
      if (at(6).shown !== zhText) {
        faults.push(
          `(d) comparison Chinese text ${JSON.stringify(zhText)}: read ${JSON.stringify(at(6).shown)}`,
        );
      }
    }
  }

  // --- 2. Figure schedule export (`saveFigureScheduleExport`) ---
  const schedMind = await core.createMind({
    title: language === "zh-CN" ? "数据核对表" : "Figure Schedule",
  });
  const schedClient = await connectToMind(core, schedMind.id);
  const citation: Citation = {
    passageId: "p-sched",
    documentId: doc.id,
    documentName: doc.name,
    contentHash: doc.contentHash,
    pageFrom: 1,
    pageTo: 1,
    location: { kind: "rows", sheet: "Summary", from: 4, to: 4 },
    quote: `1,200 ${inject1} ${zhText} ${figCase.text}`,
    check: "found",
    checkReason: null,
  };
  const input: FigureInput = {
    name: "rev",
    label: language === "zh-CN" ? "收入项" : "Revenue item",
    citation,
    number: {
      chars: "1,200",
      at: 0,
      value: 1200,
      scale: 1,
      scaleWord: null,
      unit: { kind: "plain" },
      decimals: 0,
      approximate: false,
      reading: null,
    },
    cell: null,
    unitStatement: null,
  };
  const calcFig: CalculatedFigure = {
    label: language === "zh-CN" ? "净差额" : "Net margin",
    formula: "rev + rev",
    inputs: [input],
    value: 2400,
    unit: { kind: "plain" },
    approximate: false,
    shown: "2,400",
    show: { language, as: "number", decimals: 0, scale: null },
    literals: [],
    engine: FORMULA_VERSION,
    written: null,
  };
  const lineText = `Code ${leadCode} and ${zhText} had ${figCase.text} (${inject2}).`;
  writeMind(schedClient, [
    {
      type: "paragraph",
      attrs: { id: "sched-p1" },
      content: [{ type: "text", text: lineText }],
    },
    {
      type: "paragraph",
      attrs: { id: "sched-p2" },
      content: [
        { type: "text", text: "Calculated: " },
        calculatedFigureNode(calcFig, "calc-1") as never,
      ],
    },
  ]);
  await schedClient.settled();
  // Mark the figure in sched-p1 as supported with source value = figCase.text so figureScheduleBook exports it.
  schedClient.doc.transact(() => {
    const blocks = schedClient.doc.getXmlFragment(MIND_CONTENT_FIELD);
    const block = blocks.get(0);
    if (!(block instanceof Y.XmlElement)) return;
    const occs = figuresInMind(blocks);
    const target = occs[0];
    if (!target) return;
    const full = textOf(block);
    const base: ClaimCheckAttributes = {
      id: "chk-1",
      request: "req-1",
      action: "check-against-documents",
      state: "supported",
      reason: null,
      detail: null,
      providerId: "ollama",
      modelId: "local-model",
      text: full,
      evidence: citation,
      says: `${inject1} ${zhText}`,
      unsupported: null,
      calculation: null,
      citedCaseUnchecked: false,
      citedCaseFound: false,
      scope: { folderId: null, widened: true },
      versions: [{ documentId: doc.id, contentHash: doc.contentHash }],
      excluded: [],
      checkedAt: "2026-12-01T09:00:00.000Z",
    };
    const figAttr: FigureCheckAttributes = {
      ...base,
      ...target,
      sourceInput: null,
      source: citation,
      roundedFrom: null,
      difference: null,
      footing: [],
    };
    markSentence(block, 0, full.length, { ...base, figures: [figAttr], remainder: null });
  });
  await schedClient.settled();

  const schedSaved = await core.saveFigureScheduleExport(schedMind.id);
  if (schedSaved.status !== "saved") {
    faults.push(`(d) figure schedule export failed: ${schedSaved.status}`);
  } else {
    const bytes = new Uint8Array(await readFile(schedSaved.file.path));
    const raw = readRawXmlCells(bytes);
    for (const f of raw.faults) faults.push(`(d) figure schedule package: ${f}`);
    // Calculated figure starts with "= 150" and quote/says start with inject1 (=, +, -, @): none may be <f>!
    const formulaCells = raw.cells.filter((c) => c.hasFormula);
    if (formulaCells.length > 0) {
      faults.push(
        `(d) figure schedule wrote unexpected formula cells: ${formulaCells.map((c) => `${c.ref}=${c.formula}`).join(", ")}`,
      );
    }
    const allTexts = raw.cells.map((c) => c.text);
    if (!allTexts.some((t) => t.includes(zhText))) {
      faults.push(`(d) figure schedule lost Chinese text ${JSON.stringify(zhText)}`);
    }
    if (!allTexts.some((t) => t.includes(inject1))) {
      faults.push(`(d) figure schedule lost prefix text ${JSON.stringify(inject1)}`);
    }
    const { sheets } = await readWorkbook(bytes, undefined, {});
    if (sheets.length === 0) faults.push("(d) figure schedule: readWorkbook returned no sheets");
  }

  // --- 3. Direct `writeXlsx` + `figureCell` round-trip ---
  const directInputs = [...FORMULA_PREFIX_TEXTS, leadCode, zhText, figCase.text, dateCase.text];
  const directBytes = writeXlsx(
    {
      sheets: [
        {
          id: "s1",
          name: language === "zh-CN" ? "导出汇总" : "Direct Export",
          columns: [{ id: "a" }],
          rows: directInputs.map((val, idx) => {
            const parsed = figureCell(val, language);
            return {
              id: `r-${idx}`,
              cells: [
                parsed
                  ? { column: "a", value: parsed.value, format: parsed.format }
                  : { column: "a", value: { kind: "text", text: val } },
              ],
            };
          }),
        },
      ],
    },
    deflateRawSync,
    { author: "IncarnaMind", created: "2026-12-01T09:00:00.000Z" },
  );
  const directRaw = readRawXmlCells(directBytes);
  for (const f of directRaw.faults) faults.push(`(d) writeXlsx package: ${f}`);
  faults.push(
    ...assertNoInjectionFormula("(d) writeXlsx", directRaw.cells, [
      ...FORMULA_PREFIX_TEXTS,
      leadCode,
      zhText,
    ]),
  );
  const [directSheet] = (await readWorkbook(directBytes, undefined, {})).sheets;
  if (!directSheet) {
    faults.push("(d) writeXlsx: readWorkbook returned no sheets");
  } else {
    directInputs.forEach((expected, idx) => {
      const row = idx + 1;
      const cell = directSheet.cells.find((c) => c.row === row && c.column === 0);
      const shown = directSheet.layout?.shown.get(cellIndex(row, 0))?.text ?? cell?.value ?? "";
      const parsed = figureCell(expected, language);
      if (!parsed) {
        if (shown !== expected) {
          faults.push(
            `(d) writeXlsx text ${JSON.stringify(expected)}: readWorkbook gave ${JSON.stringify(shown)}`,
          );
        }
      } else if (parsed.value.kind === "date") {
        if (!cell?.numeric || cell.value !== parsed.value.date) {
          faults.push(
            `(d) writeXlsx date ${expected}: read numeric=${cell?.numeric} value=${cell?.value}`,
          );
        }
      } else if (parsed.value.kind === "number") {
        if (!cell?.numeric || cell.raw === undefined || !near(cell.raw, parsed.value.number)) {
          faults.push(
            `(d) writeXlsx number ${expected}: read numeric=${cell?.numeric} raw=${cell?.raw}`,
          );
        }
      }
    });
  }

  return faults;
}
