/**
 * Generates the in-memory fixture files for the `everyday` live-profile set (#4392):
 * 1. One ~300-page varied, non-templated PDF with 8 planted facts at known pages (`buildPdf`).
 * 2. A Folder of 12 mixed-format Documents (Markdown, Word, PDF, workbook), 1 to 3 pages each,
 *    hand-written for Meridian Logistics with 12 scored facts (one per Document).
 * 3. A 6-paragraph Note with figures in every paragraph.
 *
 * Everything is built deterministically in both English and Simplified Chinese at run start;
 * no binary fixture is ever checked into git.
 */
import { docxOf, type SheetInput } from "../../tests/helpers/office";
import { buildPdf, type PdfPage } from "../../tests/helpers/pdf";
import { buildZip } from "../../tests/helpers/zip";
import { EVERYDAY_FOLDER_EN } from "./everydayFolderEn";
import type { EverydayFolderDocContent } from "./everydayFolderTypes";
import { EVERYDAY_FOLDER_ZH } from "./everydayFolderZh";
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
import { createProseComposer, wrapPdfLines } from "./everydayProse";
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

function buildFolderDocumentContent(
  lang: PromptLang,
  spec: EverydayFolderDocSpec,
  source: EverydayFolderDocContent,
): Buffer | string {
  if (source.kind !== spec.kind) {
    throw new Error(
      `Fixture kind mismatch for ${spec.filename}: expected ${spec.kind}, got ${source.kind}`,
    );
  }
  if (source.kind === "markdown") return source.markdown;
  if (source.kind === "docx") {
    return docxOf(
      source.blocks.map((block) =>
        block.heading ? { text: block.text, heading: block.heading } : { text: block.text },
      ),
      { coreXml: undefined, header: source.header },
    );
  }
  if (source.kind === "pdf") {
    const pages: PdfPage[] = source.pages.map((page) => {
      const lines: string[] = [page.title];
      for (const paragraph of page.paragraphs) {
        lines.push(...wrapPdfLines(paragraph, lang));
      }
      return pdfPageFromLines(lang, lines);
    });
    return Buffer.from(buildPdf(pages));
  }
  return buildValidXlsx(source.sheets);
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

/** Builds the Folder of 12 mixed-format Documents (1 to 3 pages each) with 12 scored facts. */
export function buildEverydayFolderDocs(lang: PromptLang): EverydayFolderFixture {
  const specs = EVERYDAY_FOLDER_DOC_SPECS[lang];
  const library = lang === "zh" ? EVERYDAY_FOLDER_ZH : EVERYDAY_FOLDER_EN;
  const documents: EverydayFolderDocument[] = specs.map((spec) => {
    const source = library[spec.filename];
    if (!source) {
      throw new Error(`Missing handwritten everyday folder content for ${lang}/${spec.filename}`);
    }
    return {
      filename: spec.filename,
      kind: spec.kind,
      pages: spec.pages,
      content: buildFolderDocumentContent(lang, spec, source),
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
