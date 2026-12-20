/**
 * Generates the in-memory fixture files for the `everyday` live-profile set (#4392):
 * 1. One ~300-page varied, non-templated PDF with 8 planted facts at known pages (`buildPdf`).
 * 2. A Folder of 12 mixed-format Documents (Markdown, Word, PDF, workbook), 2 to 20 pages each,
 *    with 12 planted facts (one per Document).
 * 3. A 6-paragraph Note with figures in every paragraph.
 *
 * Everything is built deterministically in both English and Simplified Chinese at run start;
 * no binary fixture is ever checked into git.
 */
import { docxOf, type SheetInput } from "../../tests/helpers/office";
import { buildPdf, type PdfPage } from "../../tests/helpers/pdf";
import { buildZip } from "../../tests/helpers/zip";
import {
  EVERYDAY_EDIT_FOLDER_NAME,
  EVERYDAY_EDIT_NOTE_TITLE,
  EVERYDAY_EDIT_PARAGRAPHS,
  EVERYDAY_EDIT_STANDALONE_FILENAME,
  EVERYDAY_FOLDER_DOC_SPECS,
  EVERYDAY_FOLDER_NAME,
  EVERYDAY_LARGE_PDF_FILENAME,
  EVERYDAY_LARGE_PDF_FOLDER_NAME,
  EVERYDAY_LARGE_PDF_PAGE_COUNT,
  EVERYDAY_PDF_FACTS,
  EVERYDAY_REQUEST_PROMPTS,
  EVERYDAY_TARGET_PDF_FACT_INDEX,
  type EverydayFolderDocSpec,
  type EverydayPlantedFact,
} from "./everydayMeta";
import { createProseComposer, type ProseComposer, wrapPdfLines } from "./everydayProse";
import type { PromptLang } from "./fixtures";

export {
  EVERYDAY_EDIT_FOLDER_NAME,
  EVERYDAY_EDIT_NOTE_TITLE,
  EVERYDAY_EDIT_PARAGRAPHS,
  EVERYDAY_EDIT_STANDALONE_FILENAME,
  EVERYDAY_FOLDER_DOC_SPECS,
  EVERYDAY_FOLDER_NAME,
  EVERYDAY_LARGE_PDF_FILENAME,
  EVERYDAY_LARGE_PDF_FOLDER_NAME,
  EVERYDAY_LARGE_PDF_PAGE_COUNT,
  EVERYDAY_PDF_FACTS,
  EVERYDAY_REQUEST_PROMPTS,
  EVERYDAY_TARGET_PDF_FACT_INDEX,
  type EverydayFolderDocSpec,
  type EverydayPlantedFact,
};

export interface EverydayLargePdfFixture {
  readonly lang: PromptLang;
  readonly filename: string;
  readonly folderName: string;
  readonly pageCount: number;
  readonly pdfBytes: Buffer;
  readonly facts: readonly EverydayPlantedFact[];
  readonly targetFact: EverydayPlantedFact;
  readonly prompt: string;
  readonly pageParagraphs: readonly (readonly string[])[];
}

export interface EverydayFolderDocument {
  readonly filename: string;
  readonly kind: "markdown" | "docx" | "pdf" | "xlsx";
  readonly pages: number;
  readonly content: Buffer | string;
  readonly fact: EverydayPlantedFact;
}

export interface EverydayFolderFixture {
  readonly lang: PromptLang;
  readonly folderName: string;
  readonly documents: readonly EverydayFolderDocument[];
  readonly facts: readonly EverydayPlantedFact[];
  readonly prompt: string;
}

export interface EverydayEditFixture {
  readonly lang: PromptLang;
  readonly folderName: string;
  readonly noteTitle: string;
  readonly standaloneFilename: string;
  readonly paragraphs: readonly string[];
  readonly targetIndex: number;
  readonly prompt: string;
}

function pdfPageFromLines(lang: PromptLang, lines: readonly string[]): PdfPage {
  return lang === "zh" ? { chineseLines: lines } : { lines };
}

/** Builds the ~300-page varied PDF with 8 planted facts at known pages in `en` or `zh`. */
export function buildEverydayLargePdf(lang: PromptLang): EverydayLargePdfFixture {
  const facts = EVERYDAY_PDF_FACTS[lang];
  const factByPage = new Map<number, EverydayPlantedFact>();
  for (const fact of facts) {
    if (fact.page !== undefined) factByPage.set(fact.page, fact);
  }
  const composer = createProseComposer(lang, lang === "zh" ? 202604392 : 43922026);
  const pages: PdfPage[] = [];
  const pageParagraphs: string[][] = [];
  const pagesPerChapter = 25;

  for (let i = 0; i < EVERYDAY_LARGE_PDF_PAGE_COUNT; i += 1) {
    const pageNum = i + 1;
    const chapterIdx = Math.floor(i / pagesPerChapter);
    const sectionIdx = i % pagesPerChapter;
    const chapterTitle = composer.chapterTitle(chapterIdx);
    const heading = composer.sectionHeading(chapterIdx, sectionIdx);
    const p1 = composer.nextParagraph(chapterIdx);
    const p2 = composer.nextParagraph(chapterIdx);
    const p3 = composer.nextParagraph(chapterIdx);
    const planted = factByPage.get(pageNum);
    const paragraphs = planted ? [p1, `${p2} ${planted.sentence}`, p3] : [p1, p2, p3];
    pageParagraphs.push(paragraphs);

    const headerLine =
      lang === "zh" ? `${chapterTitle} — ${heading}` : `${chapterTitle}: ${heading}`;
    const lines: string[] = [headerLine];
    for (const para of paragraphs) {
      lines.push(...wrapPdfLines(para, lang));
    }
    pages.push(pdfPageFromLines(lang, lines));
  }

  const targetFact = facts[EVERYDAY_TARGET_PDF_FACT_INDEX];
  if (!targetFact) throw new Error("Missing target PDF fact.");
  return {
    lang,
    filename: EVERYDAY_LARGE_PDF_FILENAME[lang],
    folderName: EVERYDAY_LARGE_PDF_FOLDER_NAME[lang],
    pageCount: EVERYDAY_LARGE_PDF_PAGE_COUNT,
    pdfBytes: Buffer.from(buildPdf(pages)),
    facts,
    targetFact,
    prompt: EVERYDAY_REQUEST_PROMPTS[lang].question,
    pageParagraphs,
  };
}

function buildMarkdownDoc(spec: EverydayFolderDocSpec, composer: ProseComposer): string {
  const title = composer.chapterTitle(spec.topicIndex);
  const lines: string[] = [`# ${title}`, ""];
  const targetSection = Math.max(0, Math.floor(spec.pages / 2));
  for (let p = 0; p < spec.pages; p += 1) {
    lines.push(`## ${composer.sectionHeading(spec.topicIndex, p)}`, "");
    const paraA = composer.nextParagraph(spec.topicIndex);
    const paraB = composer.nextParagraph(spec.topicIndex);
    const paraC = composer.nextParagraph(spec.topicIndex);
    lines.push(paraA, "");
    lines.push(p === targetSection ? `${paraB} ${spec.fact.sentence}` : paraB, "");
    lines.push(paraC, "");
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

function buildDocxDoc(
  lang: PromptLang,
  spec: EverydayFolderDocSpec,
  composer: ProseComposer,
): Buffer {
  const paragraphs: { text: string; heading?: number }[] = [
    { text: composer.chapterTitle(spec.topicIndex), heading: 1 },
  ];
  const targetSection = Math.max(0, Math.floor(spec.pages / 2));
  for (let p = 0; p < spec.pages; p += 1) {
    paragraphs.push({ text: composer.sectionHeading(spec.topicIndex, p), heading: 2 });
    paragraphs.push({ text: composer.nextParagraph(spec.topicIndex) });
    const mid = composer.nextParagraph(spec.topicIndex);
    paragraphs.push({ text: p === targetSection ? `${mid} ${spec.fact.sentence}` : mid });
    paragraphs.push({ text: composer.nextParagraph(spec.topicIndex) });
  }
  return docxOf(paragraphs, {
    coreXml: undefined,
    ...(lang === "zh" ? { header: "子午线区域运营档案" } : { header: "Meridian Regional Dossier" }),
  });
}

function buildFolderPdfDoc(
  lang: PromptLang,
  spec: EverydayFolderDocSpec,
  composer: ProseComposer,
): Buffer {
  const pages: PdfPage[] = [];
  const targetPage = spec.fact.page ?? Math.max(1, Math.ceil(spec.pages / 2));
  const title = composer.chapterTitle(spec.topicIndex);
  for (let i = 0; i < spec.pages; i += 1) {
    const pageNum = i + 1;
    const heading = composer.sectionHeading(spec.topicIndex, i);
    const p1 = composer.nextParagraph(spec.topicIndex);
    const p2 = composer.nextParagraph(spec.topicIndex);
    const p3 = composer.nextParagraph(spec.topicIndex);
    const lines: string[] = [lang === "zh" ? `${title} — ${heading}` : `${title}: ${heading}`];
    lines.push(...wrapPdfLines(p1, lang));
    lines.push(...wrapPdfLines(pageNum === targetPage ? `${p2} ${spec.fact.sentence}` : p2, lang));
    lines.push(...wrapPdfLines(p3, lang));
    pages.push(pdfPageFromLines(lang, lines));
  }
  return Buffer.from(buildPdf(pages));
}

const escapeXml = (text: string): string =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");

const columnName = (index: number): string => {
  let name = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  }
  return name;
};

const MINIMAL_STYLES_XML =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
  '<fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>' +
  '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
  '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
  '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
  '<cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs>' +
  "</styleSheet>";

/**
 * Builds a minimal standards-compliant OOXML `.xlsx` package that Excel and strict readers accept:
 * root `_rels/.rels`, `[Content_Types].xml` Overrides for workbook/worksheets/styles, `xl/styles.xml`,
 * and valid SpreadsheetML worksheets.
 */
function buildValidXlsx(sheets: readonly SheetInput[]): Buffer {
  const sheetOverrides = sheets
    .map(
      (_, index) =>
        `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
    )
    .join("");
  const contentTypesXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
    sheetOverrides +
    '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
    "</Types>";

  const rootRelsXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
    "</Relationships>";

  const workbookXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
    `<sheets>${sheets
      .map(
        (sheet, index) =>
          `<sheet name="${escapeXml(sheet.name)}" sheetId="${index + 1}"${sheet.state ? ` state="${sheet.state}"` : ""} r:id="rId${index + 1}"/>`,
      )
      .join("")}</sheets>` +
    "</workbook>";

  const stylesRelId = `rId${sheets.length + 1}`;
  const workbookRelsXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    sheets
      .map(
        (_, index) =>
          `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`,
      )
      .join("") +
    `<Relationship Id="${stylesRelId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
    "</Relationships>";

  const sheetXml = (sheet: SheetInput): string => {
    let maxCol = 0;
    const rowsXml = sheet.rows
      .map((cells, rowIdx) => {
        if (cells.length > maxCol) maxCol = cells.length;
        const rowNum = rowIdx + 1;
        const cellsXml = cells
          .map((value, colIdx) => {
            const ref = `${columnName(colIdx)}${rowNum}`;
            return typeof value === "number"
              ? `<c r="${ref}"><v>${value}</v></c>`
              : `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(value)}</t></is></c>`;
          })
          .join("");
        return `<row r="${rowNum}">${cellsXml}</row>`;
      })
      .join("");
    const dimension =
      sheet.rows.length > 0 && maxCol > 0
        ? `<dimension ref="A1:${columnName(maxCol - 1)}${sheet.rows.length}"/>`
        : "";
    return (
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      `${dimension}<sheetData>${rowsXml}</sheetData>` +
      "</worksheet>"
    );
  };

  return buildZip([
    { name: "[Content_Types].xml", data: contentTypesXml },
    { name: "_rels/.rels", data: rootRelsXml },
    { name: "xl/workbook.xml", data: workbookXml },
    { name: "xl/_rels/workbook.xml.rels", data: workbookRelsXml },
    { name: "xl/styles.xml", data: MINIMAL_STYLES_XML },
    ...sheets.map((sheet, index) => ({
      name: `xl/worksheets/sheet${index + 1}.xml`,
      data: sheetXml(sheet),
    })),
  ]);
}

function buildWorkbookDoc(lang: PromptLang, spec: EverydayFolderDocSpec): Buffer {
  // Two distinct workbooks: tariff schedule (topicIndex 3) and depot energy ledger (topicIndex 7).
  // Background numeric cells stay inside small disjoint integer ranges so they never collide with
  // any planted figure across the 12 Documents.
  if (spec.topicIndex === 3) {
    const lanes =
      lang === "zh"
        ? ["北码头闸口", "西港池闸口", "东港区闸口", "南支线闸口", "中转闸口", "联运闸口"]
        : [
            "North Gate",
            "West Basin Gate",
            "East Quay Gate",
            "South Spur Gate",
            "Transit Gate",
            "Intermodal Gate",
          ];
    const cargoTypes =
      lang === "zh"
        ? ["标准干箱", "高箱", "开顶箱", "框架箱", "拼箱货", "件杂货"]
        : ["Dry Box", "High Cube", "Open Top", "Flat Rack", "Consolidated", "Breakbulk"];
    const sheet1Rows: (string | number)[][] = [
      lang === "zh"
        ? ["项目代码", "闸口区段", "货类", "标准费率", "备注"]
        : ["Schedule Code", "Gate Zone", "Cargo Class", "Base Rate", "Notes"],
    ];
    for (let i = 0; i < 40; i += 1) {
      sheet1Rows.push([
        `TR-${String(i + 1).padStart(2, "0")}`,
        lanes[i % lanes.length] ?? "",
        cargoTypes[i % cargoTypes.length] ?? "",
        32 + (i % 45),
        lang === "zh" ? "常规作业时段适用" : "Standard daylight handling window",
      ]);
    }
    const sheet2Rows: (string | number)[][] = [
      lang === "zh"
        ? ["专闸项", "码头", "核定费率", "计费单位", "说明"]
        : ["Special Item", "Quay", "Approved Tariff", "Unit", "Contract Note"],
      lang === "zh"
        ? ["冷藏箱专闸装卸费", "子午线码头", 284.75, "元/箱", spec.fact.sentence]
        : [
            "Special Reefer Gate Tariff",
            "Meridian Quay",
            284.75,
            "USD/container",
            spec.fact.sentence,
          ],
    ];
    for (let i = 0; i < 35; i += 1) {
      sheet2Rows.push([
        lang === "zh" ? `附加项-${i + 1}` : `Surcharge-${i + 1}`,
        lanes[i % lanes.length] ?? "",
        14 + (i % 28),
        lang === "zh" ? "元/次" : "USD/move",
        lang === "zh" ? "按月复核备案" : "Reviewed monthly by port tariff desk",
      ]);
    }
    const sheet3Rows: (string | number)[][] = [
      lang === "zh"
        ? ["季次", "港口区域", "附加系数", "状态"]
        : ["Period", "Port Zone", "Index", "Status"],
    ];
    for (let i = 0; i < 35; i += 1) {
      sheet3Rows.push([
        lang === "zh" ? `周期-${i + 1}` : `Cycle-${i + 1}`,
        lanes[i % lanes.length] ?? "",
        10 + (i % 15),
        lang === "zh" ? "现行有效" : "Active",
      ]);
    }
    const sheets: SheetInput[] = [
      { name: lang === "zh" ? "常规闸口费率" : "Standard_Rates", rows: sheet1Rows },
      { name: lang === "zh" ? "冷藏专闸费率" : "Reefer_Schedule", rows: sheet2Rows },
      { name: lang === "zh" ? "周期附加说明" : "Cycle_Notes", rows: sheet3Rows },
    ];
    return buildValidXlsx(sheets);
  }

  const depots =
    lang === "zh"
      ? ["北港分拨场", "西湾冷链站", "东区集运站", "南岭调度场", "河口仓储站", "中城中转场"]
      : [
          "North Port Depot",
          "West Bay Cold Hub",
          "East Freight Yard",
          "South Ridge Depot",
          "Estuary Store",
          "Midtown Hub",
        ];
  const makeMonthlySheet = (sheetIdx: number): (string | number)[][] => {
    const rows: (string | number)[][] = [
      lang === "zh"
        ? ["台账编号", "场站名称", "常规用电", "照明用电", "备注"]
        : ["Entry ID", "Depot", "Base Load", "Lighting Load", "Notes"],
    ];
    for (let i = 0; i < 55; i += 1) {
      rows.push([
        `EN-${sheetIdx}-${String(i + 1).padStart(2, "0")}`,
        depots[i % depots.length] ?? "",
        112 + ((i + sheetIdx * 7) % 65),
        21 + ((i + sheetIdx * 3) % 18),
        lang === "zh" ? "计量表自动采集" : "Captured via automated sub-meter",
      ]);
    }
    return rows;
  };
  const solarRows: (string | number)[][] = [
    lang === "zh"
      ? ["指标项", "覆盖范围", "数值", "单位", "汇总说明"]
      : ["Metric", "Coverage", "Value", "Unit", "Summary Note"],
    lang === "zh"
      ? ["屋顶光伏年发电总量", "全部区域场站", 6428, "兆瓦时", spec.fact.sentence]
      : ["Annual Rooftop Solar Generation", "All Regional Depots", 6428, "MWh", spec.fact.sentence],
  ];
  for (let i = 0; i < 40; i += 1) {
    solarRows.push([
      lang === "zh" ? `分站逆变器-${i + 1}` : `Inverter-Bay-${i + 1}`,
      depots[i % depots.length] ?? "",
      41 + (i % 33),
      lang === "zh" ? "千瓦" : "kW",
      lang === "zh" ? "并网运行正常" : "Grid-tied nominal output",
    ]);
  }
  const sheets: SheetInput[] = [
    { name: lang === "zh" ? "第一季能耗" : "Quarter_One", rows: makeMonthlySheet(1) },
    { name: lang === "zh" ? "第二季能耗" : "Quarter_Two", rows: makeMonthlySheet(2) },
    { name: lang === "zh" ? "第三季能耗" : "Quarter_Three", rows: makeMonthlySheet(3) },
    { name: lang === "zh" ? "光伏发电汇总" : "Solar_Summary", rows: solarRows },
  ];
  return buildValidXlsx(sheets);
}

/** Builds the Folder of 12 mixed-format Documents (2 to 20 pages each) with 12 planted facts. */
export function buildEverydayFolderDocs(lang: PromptLang): EverydayFolderFixture {
  const specs = EVERYDAY_FOLDER_DOC_SPECS[lang];
  const composer = createProseComposer(lang, lang === "zh" ? 99439212 : 12439299);
  const documents: EverydayFolderDocument[] = specs.map((spec) => {
    let content: Buffer | string;
    if (spec.kind === "markdown") content = buildMarkdownDoc(spec, composer);
    else if (spec.kind === "docx") content = buildDocxDoc(lang, spec, composer);
    else if (spec.kind === "pdf") content = buildFolderPdfDoc(lang, spec, composer);
    else content = buildWorkbookDoc(lang, spec);
    return {
      filename: spec.filename,
      kind: spec.kind,
      pages: spec.pages,
      content,
      fact: spec.fact,
    };
  });
  return {
    lang,
    folderName: EVERYDAY_FOLDER_NAME[lang],
    documents,
    facts: documents.map((d) => d.fact),
    prompt: EVERYDAY_REQUEST_PROMPTS[lang].summary,
  };
}

/** Builds the 6-paragraph Note fixture with figures in every paragraph. */
export function buildEverydayEditNote(lang: PromptLang): EverydayEditFixture {
  return {
    lang,
    folderName: EVERYDAY_EDIT_FOLDER_NAME[lang],
    noteTitle: EVERYDAY_EDIT_NOTE_TITLE[lang],
    standaloneFilename: EVERYDAY_EDIT_STANDALONE_FILENAME[lang],
    paragraphs: EVERYDAY_EDIT_PARAGRAPHS[lang],
    targetIndex: 2,
    prompt: EVERYDAY_REQUEST_PROMPTS[lang].edit,
  };
}
