/**
 * Workbook date cells whose format omits the day read as year-month ("2025-01") or year ("2025"),
 * never with an invented day 01, while keeping Citations, highlights, calculations, analysis
 * tables, search, and other check results intact across PROCESSING_VERSION 48.
 */
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { type CheckItem, DATABASE_FILE, type Document } from "../../src/core";
import { namesPeriod, periodOfCell } from "../../src/core/agents/statedPeriods";
import { readNumbers } from "../../src/core/analysis/columnNumbers";
import { sheetRows } from "../../src/core/analysis/ranges";
import { workbookToWholeTable } from "../../src/core/analysis/wholeFile";
import { looksLikeFigure } from "../../src/core/documents/formats/grid";
import { displayNumber } from "../../src/core/documents/formats/numberDisplay";
import { builtInFormat } from "../../src/core/documents/formats/numbers";
import { formatNumber } from "../../src/core/documents/formats/numberText";
import { extractXlsx } from "../../src/core/documents/formats/xlsx";
import { CURRENT_SINCE, PROCESSING_VERSION } from "../../src/core/documents/processing";
import { figureCell } from "../../src/core/exports/figureCells";
import { openDatabase } from "../../src/core/storage";
import { workbookModel } from "../../src/core/workbooks/model";
import { placeKey, recalculate, WorkbookEngine } from "../../src/core/workbooks/recalculate";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { readFigures } from "../../src/shared/figures";
import { countsOf } from "../helpers/checkedFiles";
import { checkingModel } from "../helpers/checks";
import { checkedResult, citationOf } from "../helpers/citations";
import { createTempDataFolder, queryDatabase, startCore } from "../helpers/core";
import {
  addAndProcess,
  createSourceFolder,
  waitForProcessing,
  writeSourceFile,
} from "../helpers/documents";
import { appResult, checkFile, connectToFileCheck } from "../helpers/fileChecks";
import { connectToMind } from "../helpers/mindClient";
import { note, readMind, writeMind } from "../helpers/minds";
import { type ModelCall, scriptedModels } from "../helpers/models";
import { buildPdf } from "../helpers/pdf";
import { paragraph, wordFile } from "../helpers/word";
import { buildZip } from "../helpers/zip";

const NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships";
const DOC_REL_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

const escapeXml = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

interface StyledWorkbookOptions {
  customFormats?: readonly { id: number; code: string }[];
  cellXfs: readonly number[];
  rowsXml: string;
  date1904?: boolean;
}

function styledWorkbook({
  customFormats = [],
  cellXfs,
  rowsXml,
  date1904 = false,
}: StyledWorkbookOptions): Uint8Array {
  const numFmts =
    customFormats.length === 0
      ? ""
      : `<numFmts count="${customFormats.length}">${customFormats
          .map(({ id, code }) => `<numFmt numFmtId="${id}" formatCode="${escapeXml(code)}"/>`)
          .join("")}</numFmts>`;
  const styles =
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<styleSheet xmlns="${NS}">${numFmts}<cellXfs count="${cellXfs.length}">${cellXfs
      .map((id) => `<xf numFmtId="${id}"${id === 0 ? "" : ' applyNumberFormat="1"'}/>`)
      .join("")}</cellXfs></styleSheet>`;
  const workbookPr = date1904 ? '<workbookPr date1904="1"/>' : "";
  return new Uint8Array(
    buildZip([
      {
        name: "[Content_Types].xml",
        data:
          '<?xml version="1.0" encoding="UTF-8"?>' +
          '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
          '<Default Extension="xml" ContentType="application/xml"/>' +
          '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
          '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
          '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
          "</Types>",
      },
      {
        name: "_rels/.rels",
        data:
          `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="${REL_NS}">` +
          `<Relationship Id="rId1" Type="${DOC_REL_NS}/officeDocument" Target="xl/workbook.xml"/>` +
          "</Relationships>",
      },
      {
        name: "xl/workbook.xml",
        data:
          `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="${NS}" xmlns:r="${DOC_REL_NS}">${workbookPr}` +
          '<sheets><sheet name="Schedule" sheetId="1" r:id="rId1"/></sheets></workbook>',
      },
      {
        name: "xl/_rels/workbook.xml.rels",
        data:
          `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="${REL_NS}">` +
          `<Relationship Id="rId1" Type="${DOC_REL_NS}/worksheet" Target="worksheets/sheet1.xml"/>` +
          `<Relationship Id="rId2" Type="${DOC_REL_NS}/styles" Target="styles.xml"/>` +
          "</Relationships>",
      },
      { name: "xl/styles.xml", data: styles },
      {
        name: "xl/worksheets/sheet1.xml",
        data: `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="${NS}"><sheetData>${rowsXml}</sheetData></worksheet>`,
      },
    ]),
  );
}

const inlineCell = (ref: string, text: string) =>
  `<c r="${ref}" t="inlineStr"><is><t>${escapeXml(text)}</t></is></c>`;

/** Downgrades a workbook in SQLite to alpha.14's exact stored text (invented -01 day, v47). */
function downgradeToAlpha14(dataDir: string, oldVersion = 47): void {
  const inventDay = (text: string) =>
    text.replaceAll("\t2025-01\t", "\t2025-01-01\t").replaceAll("\t2025-02\t", "\t2025-02-01\t");
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  db.transaction(() => {
    for (const { id, text } of db.all<{ id: string; text: string }>(
      "SELECT id, text FROM passages",
    )) {
      db.run("UPDATE passages SET text = ? WHERE id = ?", [inventDay(text), id]);
    }
    const pages = db.all<{ id: string; text: string; anchors: string | null }>(
      "SELECT id, text, anchors FROM document_pages",
    );
    for (const { id, text, anchors } of pages) {
      const next = inventDay(text);
      if (next === text) continue;
      const parsed = JSON.parse(anchors ?? "[]") as {
        target: string;
        start: number;
        end: number;
      }[];
      const moved = parsed.map((anchor) => {
        const before = inventDay(text.slice(0, anchor.start));
        const span = text.slice(anchor.start, anchor.end);
        const nextSpan =
          span === "2025-01" ? "2025-01-01" : span === "2025-02" ? "2025-02-01" : span;
        return { ...anchor, start: before.length, end: before.length + nextSpan.length };
      });
      db.run("UPDATE document_pages SET text = ?, anchors = ? WHERE id = ?", [
        next,
        JSON.stringify(moved),
        id,
      ]);
    }
    db.run("UPDATE documents SET processing_version = ?", [oldVersion]);
    db.run("UPDATE text_fingerprints SET read_digest = NULL");
  });
  db.close();
}

describe("month-only and year-only workbook dates", () => {
  test("formatNumber omits the day when the format does, keeps full ISO for day-only, and covers 1904 and month ends", () => {
    // 2025-01-01 = 45658, 2025-01-15 = 45672, 2025-01-31 = 45688, 2024-02-29 = 45351 (1900 system).
    expect(formatNumber(45658, "mmm-yy")).toBe("2025-01");
    expect(formatNumber(45658, "mmmm yyyy")).toBe("2025-01");
    expect(formatNumber(45658, 'yyyy"年"m"月"')).toBe("2025-01");
    expect(formatNumber(45658, '[$-804]yyyy"年"m"月";@')).toBe("2025-01");
    expect(formatNumber(45658, "yyyy/m")).toBe("2025-01");
    expect(formatNumber(45658, builtInFormat(17))).toBe("2025-01");
    for (const id of [27, 36, 50, 52, 57]) {
      expect(formatNumber(45658, builtInFormat(id)), `built-in ${id}`).toBe("2025-01");
    }

    // Year-only formats read as the four-digit year.
    expect(formatNumber(45658, "yyyy")).toBe("2025");
    expect(formatNumber(45658, 'yyyy"年"')).toBe("2025");
    expect(formatNumber(45658, "yy")).toBe("2025");

    // Formats showing a day without a year stay the full ISO date.
    expect(formatNumber(45672, "d-mmm")).toBe("2025-01-15");
    expect(formatNumber(45672, builtInFormat(16))).toBe("2025-01-15");
    expect(formatNumber(45672, "m/d")).toBe("2025-01-15");
    for (const id of [28, 29, 30, 31, 51, 53, 54, 58]) {
      expect(formatNumber(45672, builtInFormat(id)), `built-in ${id}`).toBe("2025-01-15");
    }

    // Chinese built-in time formats stay times, never dates.
    expect(formatNumber(9.5 / 24, builtInFormat(32))).toBe("9时30分");
    expect(formatNumber(9.5 / 24, builtInFormat(33))).toBe("9时30分00秒");
    expect(formatNumber(9.5 / 24, builtInFormat(34))).toBe("上午9时30分");
    expect(formatNumber(15.25 / 24, builtInFormat(35))).toBe("下午3时15分00秒");
    expect(displayNumber(15.25 / 24, builtInFormat(55)).text).toBe("下午3时15分");

    // Last day of a month (including leap day and late-day fractional time) never rolls into the next month.
    expect(formatNumber(45688, "mmm-yy")).toBe("2025-01");
    expect(formatNumber(45688.999, 'yyyy"年"m"月"')).toBe("2025-01");
    expect(formatNumber(45351, "mmmm yyyy")).toBe("2024-02");
    expect(formatNumber(45351.999, "yyyy")).toBe("2024");

    // 1904 date system: 2025-01-31 is serial 44226, 2024-02-29 is serial 43889.
    expect(formatNumber(44226, 'yyyy"年"m"月"', true)).toBe("2025-01");
    expect(formatNumber(44226, "mmm-yy", true)).toBe("2025-01");
    expect(formatNumber(44226, "yyyy", true)).toBe("2025");
    expect(formatNumber(44226, "d-mmm", true)).toBe("2025-01-31");
    expect(formatNumber(43889, builtInFormat(27), true)).toBe("2024-02");
    expect(formatNumber(43889.999, builtInFormat(27), true)).toBe("2024-02");
  });

  test("extractXlsx reads month-only, year-only, Chinese built-in, 1904, ISO t='d', and worked formula dates", async () => {
    const bytes = styledWorkbook({
      customFormats: [
        { id: 164, code: 'yyyy"年"m"月"' },
        { id: 165, code: "mmmm yyyy" },
        { id: 166, code: "yyyy/m" },
        { id: 167, code: "yyyy" },
      ],
      // s=0 General, 1=164, 2=165, 3=166, 4=167, 5=built-in 17, 6=built-in 27, 7=built-in 16, 8=built-in 28
      cellXfs: [0, 164, 165, 166, 167, 17, 27, 16, 28],
      rowsXml: [
        `<row r="1">${inlineCell("A1", "Project")}${inlineCell("B1", "Start")}${inlineCell("C1", "Year")}${inlineCell("D1", "Exact")}${inlineCell("E1", "NextMonth")}</row>`,
        `<row r="2">${inlineCell("A2", "Alpha")}<c r="B2" s="1"><v>45658</v></c><c r="C2" s="4"><v>45658</v></c><c r="D2" s="7"><v>45672</v></c><c r="E2" s="1"><f>EDATE(B2,1)</f></c></row>`,
        `<row r="3">${inlineCell("A3", "Beta")}<c r="B3" s="5"><v>45688</v></c><c r="C3" s="6"><v>45351</v></c><c r="D3" s="8"><v>45672</v></c></row>`,
        `<row r="4">${inlineCell("A4", "Gamma")}<c r="B4" t="d" s="1"><v>2025-05-01</v></c><c r="C4" s="2"><v>45778</v></c><c r="D4" s="3"><v>45808</v></c></row>`,
      ].join(""),
    });

    const { units, workbook } = await extractXlsx(bytes);
    const lines = (units[0]?.text ?? "").split("\n");
    expect(lines[1]).toBe("Alpha\t2025-01\t2025\t2025-01-15\t");
    expect(lines[2]).toBe("Beta\t2025-01\t2024-02\t2025-01-15\t");
    expect(lines[3]).toBe("Gamma\t2025-05\t2025-05\t2025-05\t");
    expect(units[0]?.label?.worked?.E2).toBe("2025-02");

    // Downstream 1: calculated figures still use the saved serial number (EDATE, YEAR, MONTH, DAYS).
    const model = workbookModel("doc-1", "hash-1", units);
    expect(model).not.toBeNull();
    const sheet = model?.sheets[0];
    expect(sheet?.cells.get(2 * 16_384 + 1)?.saved).toBe(45658);
    expect(sheet?.cells.get(2 * 16_384 + 2)?.saved).toBe(45658);
    if (model && sheet) {
      const engine = new WorkbookEngine(model);
      const run = await recalculate(engine, [placeKey(sheet, 2, 4)]);
      expect(run.results.get(placeKey(sheet, 2, 4))?.worked).toBe(45689);
    }

    // Downstream 2: Analysis tables keep "2025-01" as text (never a number or range).
    const rows = sheetRows(units, "Schedule");
    expect(rows.get(2)?.[1]).toBe("2025-01");
    expect(readNumbers([[rows.get(2)?.[1] ?? null, rows.get(3)?.[1] ?? null]])).toEqual([
      ["2025-01", "2025-01"],
    ]);
    const whole = workbookToWholeTable(workbook, true);
    expect(whole.sheets[0]?.rows[1]?.[1]).toBe("2025-01");

    // Downstream 3: 1904 workbook.
    const book1904 = styledWorkbook({
      customFormats: [{ id: 164, code: 'yyyy"年"m"月"' }],
      cellXfs: [0, 164, 17],
      date1904: true,
      rowsXml: `<row r="1">${inlineCell("A1", "Item")}${inlineCell("B1", "Month")}</row><row r="2">${inlineCell("A2", "Mac")}<c r="B2" s="1"><v>44226</v></c></row>`,
    });
    const extracted1904 = await extractXlsx(book1904);
    expect(extracted1904.units[0]?.text.split("\n")[1]).toBe("Mac\t2025-01");
  });

  test("2025-01 is never read as a number, range, or Jan 1 in figures, periods, or comparison export", () => {
    // Figures & check number extraction: never a number or a range, even beside punctuation.
    expect(readFigures("2025-01")).toEqual([]);
    expect(readFigures("2025-01.")).toEqual([]);
    expect(readFigures("2025-01, 2025-02.")).toEqual([]);
    expect(readFigures("Start date: 2025-01.")).toEqual([]);
    expect(
      readFigures("Project Alpha\t2025-01\t120", { midLine: true }).map((f) => f.value),
    ).toEqual([120]);
    expect(looksLikeFigure("2025-01")).toBe(false);

    // Periods: "2025-01" has no day, matches January 2025, and retrieves the row for 15 January 2025.
    const monthCell = periodOfCell("2025-01");
    expect(monthCell).toEqual({ year: 2025, part: "m1" });
    expect(monthCell?.day).toBeUndefined();
    expect(periodOfCell("2025")).toEqual({ year: 2025 });
    expect(namesPeriod({ year: 2025, part: "m1" }, { year: 2025, part: "m1" }, undefined)).toBe(
      true,
    );
    expect(
      namesPeriod({ year: 2025, part: "m1" }, { year: 2025, part: "m1", day: 15 }, undefined),
    ).toBe(true);
    expect(namesPeriod({ year: 2025, part: "m1" }, { year: 2025, part: "m2" }, undefined)).toBe(
      false,
    );

    // Comparison export: keeps "2025-01" as plain text instead of inventing 2025-01-01.
    expect(figureCell("2025-01", "en")).toBeNull();
    expect(figureCell("2025-01", "zh-CN")).toBeNull();
  });

  test("a check is given 2025-01 (never 2025-01-01) and search by date finds the row", {
    timeout: 60_000,
  }, async () => {
    const dataDir = await createTempDataFolder();
    const sources = await createSourceFolder();
    const calls: ModelCall[] = [];
    const monthClaim = "Project Alpha started in January 2025.";
    const dayClaim = "Project Alpha started on 15 January 2025.";
    const core = startCore(dataDir, {
      createChatModel: scriptedModels(
        checkingModel(
          {
            [monthClaim]: {
              verdict: "supported",
              quote: "Alpha\t2025-01\t120",
              says: "The schedule states January 2025 (2025-01).",
            },
            [dayClaim]: {
              verdict: "overstated",
              quote: "Alpha\t2025-01\t120",
              says: "The schedule gives only the month 2025-01, not the 15th.",
            },
          },
          calls,
        ),
      ).createChatModel,
    });
    try {
      await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
      const book = styledWorkbook({
        customFormats: [{ id: 164, code: 'yyyy"年"m"月"' }],
        cellXfs: [0, 164],
        rowsXml: [
          `<row r="1">${inlineCell("A1", "Project")}${inlineCell("B1", "Start")}${inlineCell("C1", "Budget")}</row>`,
          `<row r="2">${inlineCell("A2", "Alpha")}<c r="B2" s="1"><v>45658</v></c><c r="C2"><v>120</v></c></row>`,
        ].join(""),
      });
      await addAndProcess(core, [await writeSourceFile(sources, "Schedule.xlsx", book)]);

      // Search by date finds the month-only row.
      const found = await core.searchPassages("Alpha 2025-01");
      expect(found.some((hit) => hit.text.includes("2025-01"))).toBe(true);
      expect(found.some((hit) => hit.text.includes("2025-01-01"))).toBe(false);
      const byText = await core.searchDocumentText("2025-01");
      expect(byText.length).toBeGreaterThan(0);

      const mind = await core.createMind({ title: "Project timing" });
      const client = await connectToMind(core, mind.id);
      writeMind(client, [note(`${monthClaim} ${dayClaim}`)]);
      await client.settled();
      await core.checkMind({ requestId: "timing", mindId: mind.id, mode: "changed" });
      await client.settled();

      const spans = claimSpans(readMind(client), null);
      expect(spans.map((span) => span.check.state)).toEqual(["supported", "unsupported"]);
      expect(spans[1]?.check.unsupported?.word).toBe("overstated");
      const given = calls
        .map((call) => JSON.stringify({ prompt: call.prompt, results: call.results }))
        .join("\n");
      expect(given).toContain("Alpha\\t2025-01\\t120");
      expect(given).not.toContain("2025-01-01");
    } finally {
      core.close();
    }
  });

  test("upgrading an alpha.14 (v47) folder re-reads only workbooks, keeps Citations and highlights on the row, and preserves file check results on other cells", {
    timeout: 60_000,
  }, async () => {
    expect(PROCESSING_VERSION).toBe(48);
    expect(CURRENT_SINCE.xlsx).toBe(48);
    expect(CURRENT_SINCE.pdf).toBeLessThan(48);
    expect(CURRENT_SINCE.docx).toBeLessThan(48);

    const dataDir = await createTempDataFolder();
    const sources = await createSourceFolder();
    const calls: ModelCall[] = [];
    const start = () =>
      startCore(dataDir, {
        createChatModel: scriptedModels(
          checkingModel(
            {
              "Project Alpha — Budget: 120": {
                verdict: "supported",
                quote: "Project Alpha costs 120.",
                says: "Matches the source.",
              },
              "Project Beta — Budget: 250": {
                verdict: "supported",
                quote: "Project Beta costs 250.",
                says: "Matches the source.",
              },
              "Project Gamma — Budget: 400": {
                verdict: "supported",
                quote: "Project Gamma costs 400.",
                says: "Matches the source.",
              },
              "Project Alpha — Start: 2025-01-01": {
                verdict: "overstated",
                quote: "Project Alpha starts in 2025-01.",
                says: "Source does not name day 01.",
              },
            },
            calls,
          ),
        ).createChatModel,
      });

    const book = styledWorkbook({
      customFormats: [{ id: 164, code: 'yyyy"年"m"月"' }],
      cellXfs: [0, 164, 14],
      rowsXml: [
        `<row r="1">${inlineCell("A1", "Project")}${inlineCell("B1", "Start")}${inlineCell("C1", "Budget")}</row>`,
        `<row r="2">${inlineCell("A2", "Project Alpha")}<c r="B2" s="1"><v>45658</v></c><c r="C2"><v>120</v></c></row>`,
        `<row r="3">${inlineCell("A3", "Project Beta")}<c r="B3" s="1"><v>45689</v></c><c r="C3"><v>250</v></c></row>`,
        `<row r="4">${inlineCell("A4", "Project Gamma")}<c r="B4" s="2"><v>45731</v></c><c r="C4"><v>400</v></c></row>`,
      ].join(""),
    });

    const first = start();
    await first.saveChatProvider({ kind: "ollama", modelId: "local-model" });
    const [sheet, pdf, docx] = (await addAndProcess(first, [
      await writeSourceFile(sources, "Schedule.xlsx", book),
      await writeSourceFile(
        sources,
        "Source.pdf",
        buildPdf([
          {
            lines: [
              "Project Alpha starts in 2025-01.",
              "Project Alpha costs 120.",
              "Project Beta costs 250.",
              "Project Gamma costs 400.",
            ],
          },
        ]),
      ),
      await writeSourceFile(sources, "Memo.docx", wordFile({ body: paragraph("Memo body.") })),
    ])) as [Document, Document, Document];
    first.close();

    // Put the folder into alpha.14's stored shape (v47 with invented 2025-01-01).
    downgradeToAlpha14(dataDir, 47);

    // Prevent immediate re-read during pre-upgrade setup by temporarily marking v48 while we
    // author Citations, highlights, and file check results against the alpha.14 text.
    {
      const db = openDatabase(join(dataDir, DATABASE_FILE));
      db.run("UPDATE documents SET processing_version = ?", [PROCESSING_VERSION]);
      db.close();
    }

    const old = start();
    const rowQuoteBefore = "Project Alpha\t2025-01-01\t120";
    const highlight = await old.createAnnotation({
      documentId: sheet.id,
      parts: [{ unit: 1, text: rowQuoteBefore }],
      colour: "yellow",
    });
    const noteBefore = await old.createMind({ title: "Pre-upgrade citations" });
    const noteClient = await connectToMind(old, noteBefore.id);
    const rowCite = await citationOf(old, sheet, rowQuoteBefore);
    const cellCite = await citationOf(old, sheet, "2025-01-01");
    writeMind(noteClient, [
      {
        type: "paragraph",
        content: [
          { type: "text", text: "Row cited" },
          rowCite,
          { type: "text", text: " and cell cited" },
          cellCite,
        ],
      },
    ]);
    await noteClient.settled();
    const citeInput = (cite: typeof rowCite) => {
      const attrs = cite.attrs;
      if (!attrs) throw new Error("Missing citation attrs");
      return {
        documentId: String(attrs.documentId),
        quote: String(attrs.quote),
        pageFrom: (attrs.pageFrom as number | null) ?? null,
        pageTo: (attrs.pageTo as number | null) ?? null,
        location:
          (attrs.location as typeof rowCite.attrs extends { location?: infer L } ? L : never) ??
          null,
        contentHash: (attrs.contentHash as string | null) ?? null,
        mindId: noteBefore.id,
      };
    };
    expect(checkedResult(await old.recheckCitation(citeInput(rowCite)))).toMatchObject({
      check: "found",
      location: { kind: "rows", from: 2, to: 2 },
    });
    expect(checkedResult(await old.recheckCitation(citeInput(cellCite)))).toMatchObject({
      check: "found",
      location: { kind: "rows", from: 2, to: 2 },
    });

    const { start: checked } = await checkFile(old, sheet.id);
    expect(appResult(checked)).toMatchObject({ kind: "checked" });
    const fileItem: CheckItem = { kind: "file", documentId: sheet.id };
    const checkedFile = await connectToFileCheck(old, sheet.id);
    expect(claimSpans(readMind(checkedFile), null)).toHaveLength(4);
    old.close();

    // Mark all three Documents as v47 so the upgrade runs on next open.
    {
      const db = openDatabase(join(dataDir, DATABASE_FILE));
      db.run("UPDATE documents SET processing_version = 47");
      db.run("UPDATE text_fingerprints SET read_digest = NULL");
      db.close();
    }
    const askedBefore = calls.length;

    const upgraded = start();
    try {
      await waitForProcessing(upgraded, [sheet.id, pdf.id, docx.id]);

      // Only the workbook re-read to v48; PDF and Word stayed at v47.
      const versions = new Map(
        queryDatabase<{ id: string; processing_version: number }>(
          dataDir,
          "SELECT id, processing_version FROM documents WHERE deleted_at IS NULL",
        ).map((row) => [row.id, row.processing_version]),
      );
      expect(versions.get(sheet.id)).toBe(48);
      expect(versions.get(pdf.id)).toBe(47);
      expect(versions.get(docx.id)).toBe(47);

      // The workbook's stored text now shows 2025-01 (no invented day 01).
      const textAfter = (await upgraded.readDocumentText(sheet.id)).pages[0]?.text ?? "";
      expect(textAfter).toContain("Project Alpha\t2025-01\t120");
      expect(textAfter).not.toContain("2025-01-01");

      // Both pre-upgrade Citations on row 2 still open at row 2 and read as found.
      for (const cite of [rowCite, cellCite]) {
        expect(checkedResult(await upgraded.recheckCitation(citeInput(cite)))).toMatchObject({
          check: "found",
          location: { kind: "rows", from: 2, to: 2 },
        });
      }
      expect(
        checkedResult(
          await upgraded.recheckCitation({
            documentId: sheet.id,
            quote: "Project Alpha\t2025-01\t120",
            pageFrom: 1,
            pageTo: 1,
            mindId: noteBefore.id,
          }),
        ),
      ).toMatchObject({ check: "found", location: { kind: "rows", from: 2, to: 2 } });

      // The pre-upgrade highlight on row 2 still opens at row 2 and reads as found.
      expect(await upgraded.listAnnotations(sheet.id)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: highlight.id,
            check: "found",
            missing: false,
            location: expect.objectContaining({ kind: "rows", from: 2, to: 2 }),
          }),
        ]),
      );

      // Wait for readAgain to refresh the file check from the v48 text, keeping unchanged rows.
      const reopened = await connectToFileCheck(upgraded, sheet.id);
      for (let attempt = 0; attempt < 40; attempt++) {
        if (!JSON.stringify(readMind(reopened)).includes("2025-01-01")) break;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      const docJson = JSON.stringify(readMind(reopened));
      expect(docJson).toContain("2025-01");
      expect(docJson).not.toContain("2025-01-01");
      const spansAfter = claimSpans(readMind(reopened), null);
      expect(spansAfter.map((span) => span.check.state)).toEqual(["supported"]);
      expect((await countsOf(upgraded, reopened, reopened.targetId, "")).health.supported).toBe(1);
      expect(await upgraded.checkStates([fileItem])).toMatchObject([
        { kind: "checked", partly: true, done: 1, total: 1 },
      ]);
      expect(calls.length).toBe(askedBefore);
    } finally {
      upgraded.close();
    }
  });
});
