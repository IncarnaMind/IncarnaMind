/**
 * Every place in a file that holds words is either read (with comments attributed and never taken
 * as the file's own statements) or said in `notReadLine` and `unreadParts`.
 */
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { DATABASE_FILE } from "../../src/core";
import { formatUnitBodyText } from "../../src/core/agents/conversationFilesMeeting";
import { markedPassage } from "../../src/core/agents/markedPassage";
import { checkKeywordSearch } from "../../src/core/documents/checkSearch";
import { extractDocx } from "../../src/core/documents/formats/docx";
import { extractPptx } from "../../src/core/documents/formats/pptx";
import { extractXlsx } from "../../src/core/documents/formats/xlsx";
import { keywordText } from "../../src/core/documents/keywords";
import {
  notReadLineOfDocument,
  notReadLineOfParts,
  partialUnreadNote,
} from "../../src/core/documents/notRead";
import { KEYWORDS_INDEX_VERSION, PROCESSING_VERSION } from "../../src/core/documents/processing";
import { keywordSearch } from "../../src/core/documents/search";
import { openDatabase } from "../../src/core/storage";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { translate } from "../../src/shared/i18n";
import { englishLocation, formatLocation } from "../../src/shared/locations";
import type { Anchor, UnitKind, UnitLabel, UnitText } from "../../src/shared/units";
import { unreadPartsCounts, unreadPartsText } from "../../src/shared/unreadFiles";
import { checkingModel } from "../helpers/checks";
import { shownPassages } from "../helpers/citations";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, readMind, writeMind } from "../helpers/minds";
import { buildPdf } from "../helpers/pdf";
import { buildZip } from "../helpers/zip";

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const zipBytes = (files: Record<string, string>) =>
  buildZip(Object.entries(files).map(([name, data]) => ({ name, data })));

const t =
  (language: "en" | "zh-CN") =>
  (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
    translate(language, key, params);

function buildWorkbook(
  options: {
    includeHidden?: boolean;
    hiddenOnly?: boolean;
    includeUnworked?: boolean;
    includeNotes?: boolean;
    includeThreaded?: boolean;
    includeTextBox?: boolean;
    chartSheet?: "readable" | "empty";
    extraRow?: string;
  } = {},
): Uint8Array {
  const sheets = [
    `<sheet name="Visible" sheetId="1" r:id="rId1"/>`,
    ...(options.includeHidden
      ? [`<sheet name="Secret" sheetId="2" state="hidden" r:id="rId2"/>`]
      : []),
    ...(options.chartSheet ? [`<sheet name="ChartTab" sheetId="3" r:id="rId3"/>`] : []),
  ];
  const wbRels = [
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>`,
    ...(options.includeHidden
      ? [
          `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>`,
        ]
      : []),
    ...(options.chartSheet
      ? [
          `<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chartsheet" Target="chartsheets/sheet1.xml"/>`,
        ]
      : []),
  ];
  const sheet1Rels = [
    ...(options.includeNotes
      ? [
          `<Relationship Id="rIdC" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="../comments1.xml"/>`,
        ]
      : []),
    ...(options.includeThreaded
      ? [
          `<Relationship Id="rIdTC" Type="http://schemas.microsoft.com/office/2017/10/relationships/threadedComment" Target="../threadedComments/threadedComment1.xml"/>`,
        ]
      : []),
    ...(options.includeTextBox
      ? [
          `<Relationship Id="rIdD" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing1.xml"/>`,
        ]
      : []),
  ];
  const files: Record<string, string> = {
    "[Content_Types].xml": `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>`,
    "_rels/.rels": `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `${XML}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.join("")}</sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${wbRels.join("")}</Relationships>`,
    "xl/worksheets/sheet1.xml": `${XML}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheetData>${
      options.hiddenOnly
        ? ""
        : `
      <row r="1"><c r="A1" t="inlineStr"><is><t>Item</t></is></c><c r="B1"><v>111</v></c><c r="C1" t="inlineStr"><is><t>August</t></is></c><c r="D1" t="inlineStr"><is><t>September</t></is></c></row>
      <row r="2"><c r="A2" t="inlineStr"><is><t>Other</t></is></c><c r="B2"><v>223</v></c><c r="C2"><v>100</v></c><c r="D2"><v>200</v></c></row>
      <row r="3"><c r="A3" t="inlineStr"><is><t>Venue</t></is></c><c r="B3"><f>B1+B2</f></c><c r="C3"><v>5000</v></c><c r="D3"><v>12000</v></c></row>
      <row r="4"><c r="A4" t="inlineStr"><is><t>Tag</t></is></c><c r="B4"><f>"UNCACHED_FORMULA_TAG"</f></c></row>
      <row r="5"><c r="B5"><f>B1*2</f></c></row>
      ${options.includeUnworked ? `<row r="6"><c r="A6" t="inlineStr"><is><t>Custom</t></is></c><c r="B6"><f>UNKNOWN_FN_XYZ(B1)</f></c></row>` : ""}
      ${options.extraRow ?? ""}
    `
    }</sheetData>${options.includeTextBox ? `<drawing r:id="rIdD"/>` : ""}</worksheet>`,
  };
  if (sheet1Rels.length > 0) {
    files["xl/worksheets/_rels/sheet1.xml.rels"] =
      `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheet1Rels.join("")}</Relationships>`;
  }
  if (options.includeHidden) {
    files["xl/worksheets/sheet2.xml"] =
      `${XML}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>HIDDEN_SHEET_WORD</t></is></c></row></sheetData></worksheet>`;
  }
  if (options.includeNotes) {
    files["xl/comments1.xml"] =
      `${XML}<comments xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><authors><author>Reviewer</author><author>tc={1}</author><author>Ann Lee</author></authors><commentList>
        <comment ref="A1" authorId="0"><text><t>Reviewer:
Assumes harbour tariffs rise next quarter. 港口费率下季度调整。</t></text></comment>
        <comment ref="A2" authorId="1"><text><t>[Threaded comment] placeholder</t></text></comment>
        <comment ref="D3" authorId="2"><text><t>Ann Lee:
Includes the 4,000 deposit for the spring booking.</t></text></comment>
      </commentList></comments>`;
  }
  if (options.includeThreaded) {
    files["xl/persons/person.xml"] =
      `${XML}<personList xmlns="http://schemas.microsoft.com/office/spreadsheetml/2018/threadedcomments"><person displayName="王丽华" id="{p1}"/></personList>`;
    files["xl/threadedComments/threadedComment1.xml"] =
      `${XML}<ThreadedComments xmlns="http://schemas.microsoft.com/office/spreadsheetml/2018/threadedcomments"><threadedComment ref="A2" personId="{p1}" id="{c1}"><text>线程批注内容 THREADED_NOTE_WORD</text></threadedComment></ThreadedComments>`;
  }
  if (options.includeTextBox) {
    files["xl/drawings/drawing1.xml"] =
      `${XML}<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
        <xdr:twoCellAnchor>
          <xdr:from><xdr:col>0</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>0</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>
          <xdr:to><xdr:col>3</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>3</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to>
          <xdr:sp><xdr:txBody><a:bodyPr/><a:p><a:r><a:t>SHEET_TEXTBOX_NOTE 表格文本框说明</a:t></a:r></a:p></xdr:txBody></xdr:sp>
          <xdr:clientData/>
        </xdr:twoCellAnchor>
        <xdr:twoCellAnchor>
          <xdr:from><xdr:col>0</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>0</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>
          <xdr:to><xdr:col>2</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>2</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to>
          <xdr:sp textlink="Visible!$A$1"><xdr:txBody><a:bodyPr/><a:p><a:r><a:t>LINKED_CELL_REPEAT</a:t></a:r></a:p></xdr:txBody></xdr:sp>
          <xdr:clientData/>
        </xdr:twoCellAnchor>
      </xdr:wsDr>`;
  }
  if (options.chartSheet) {
    files["xl/chartsheets/sheet1.xml"] =
      `${XML}<chartsheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><drawing r:id="rId1"/></chartsheet>`;
    files["xl/chartsheets/_rels/sheet1.xml.rels"] =
      `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/chartDraw1.xml"/></Relationships>`;
    files["xl/drawings/chartDraw1.xml"] =
      `${XML}<cdr:userShapes xmlns:cdr="http://schemas.openxmlformats.org/drawingml/2006/chartDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><cdr:relSizeAnchor><cdr:graphicFrame><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart r:id="rId1"/></a:graphicData></a:graphic></cdr:graphicFrame></cdr:relSizeAnchor></cdr:userShapes>`;
    files["xl/drawings/_rels/chartDraw1.xml.rels"] =
      `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart1.xml"/></Relationships>`;
    files["xl/charts/chart1.xml"] =
      options.chartSheet === "readable"
        ? `${XML}<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><c:chart><c:title><c:tx><c:rich><a:bodyPr/><a:p><a:r><a:t>CHARTSHEET_REVENUE_TITLE</a:t></a:r></a:p></c:rich></c:tx></c:title></c:chart></c:chartSpace>`
        : `${XML}<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:barChart><c:ser><c:val><c:numRef><c:f>Visible!$B$1:$B$2</c:f></c:numRef></c:val></c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>`;
  }
  return zipBytes(files);
}

function buildDocx(options: {
  title?: string;
  body?: string;
  header?: string;
  chartTitle?: string;
}): Uint8Array {
  const rels = [
    ...(options.header
      ? [
          `<Relationship Id="rIdH" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>`,
        ]
      : []),
    ...(options.chartTitle
      ? [
          `<Relationship Id="rIdCh" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="charts/chart1.xml"/>`,
        ]
      : []),
  ];
  const files: Record<string, string> = {
    "[Content_Types].xml": `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>`,
    "_rels/.rels": `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
    "word/_rels/document.xml.rels": `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.join("")}</Relationships>`,
    "word/styles.xml": `${XML}<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style></w:styles>`,
    "word/document.xml": `${XML}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><w:body>
      ${options.title ? `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>${options.title}</w:t></w:r></w:p>` : ""}
      <w:p><w:r><w:t>${options.body ?? "Main Word body sentence."}</w:t></w:r></w:p>
      ${options.chartTitle ? `<w:p><w:r><w:drawing><wp:inline><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart r:id="rIdCh"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>` : ""}
      ${options.header ? `<w:sectPr><w:headerReference w:type="default" r:id="rIdH"/></w:sectPr>` : ""}
    </w:body></w:document>`,
  };
  if (options.header) {
    files["word/header1.xml"] =
      `${XML}<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>${options.header}</w:t></w:r></w:p></w:hdr>`;
  }
  if (options.chartTitle) {
    files["word/charts/chart1.xml"] =
      `${XML}<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><c:chart><c:title><c:tx><c:rich><a:bodyPr/><a:p><a:r><a:t>${options.chartTitle}</a:t></a:r></a:p></c:rich></c:tx></c:title><c:plotArea><c:barChart><c:ser><c:tx><c:strRef><c:strCache><c:pt idx="0"><c:v>Revenue</c:v></c:pt></c:strCache></c:strRef></c:tx><c:cat><c:strRef><c:strCache><c:pt idx="0"><c:v>Q1</c:v></c:pt></c:strCache></c:strRef></c:cat><c:val><c:numRef><c:numCache><c:pt idx="0"><c:v>450</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>`;
  }
  return zipBytes(files);
}

function buildDeck(options: {
  commentAuthor?: string;
  commentText?: string;
  modernReplies?: { author: string; text: string; replyAuthor: string; replyText: string };
  footer?: string;
}): Uint8Array {
  const presRels = [
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>`,
    ...(options.commentAuthor
      ? [
          `<Relationship Id="rIdA" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/commentAuthors" Target="commentAuthors.xml"/>`,
        ]
      : []),
    ...(options.modernReplies
      ? [
          `<Relationship Id="rIdMA" Type="http://schemas.microsoft.com/office/2018/10/relationships/authors" Target="authors.xml"/>`,
        ]
      : []),
  ];
  const slideRels = [
    ...(options.commentText
      ? [
          `<Relationship Id="rIdC" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="../comments/comment1.xml"/>`,
        ]
      : []),
    ...(options.modernReplies
      ? [
          `<Relationship Id="rIdMC" Type="http://schemas.microsoft.com/office/2018/10/relationships/comments" Target="../comments/modernComment1.xml"/>`,
        ]
      : []),
  ];
  const files: Record<string, string> = {
    "[Content_Types].xml": `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>`,
    "_rels/.rels": `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>`,
    "ppt/presentation.xml": `${XML}<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>`,
    "ppt/_rels/presentation.xml.rels": `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${presRels.join("")}</Relationships>`,
    "ppt/slides/slide1.xml": `${XML}<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree>
      <p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:bodyPr/><a:p><a:r><a:t>Harbour Deck</a:t></a:r></a:p></p:txBody></p:sp>
      ${options.footer !== undefined ? `<p:sp><p:nvSpPr><p:cNvPr id="3" name="Footer"/><p:cNvSpPr/><p:nvPr><p:ph type="ftr"/></p:nvPr></p:nvSpPr><p:txBody><a:bodyPr/><a:p><a:r><a:t>${options.footer}</a:t></a:r></a:p></p:txBody></p:sp>` : ""}
    </p:spTree></p:cSld></p:sld>`,
  };
  if (slideRels.length > 0) {
    files["ppt/slides/_rels/slide1.xml.rels"] =
      `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${slideRels.join("")}</Relationships>`;
  }
  if (options.commentAuthor) {
    files["ppt/commentAuthors.xml"] =
      `${XML}<p:cmAuthorLst xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cmAuthor id="0" name="${options.commentAuthor}" initials="R" lastIdx="1" clrIdx="0"/></p:cmAuthorLst>`;
  }
  if (options.commentText) {
    files["ppt/comments/comment1.xml"] =
      `${XML}<p:cmLst xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cm authorId="0" dt="2026-01-01T00:00:00.000" idx="1"><p:pos x="100" y="100"/><p:text>${options.commentText}</p:text></p:cm></p:cmLst>`;
  }
  if (options.modernReplies) {
    const m = options.modernReplies;
    files["ppt/authors.xml"] =
      `${XML}<p188:authorLst xmlns:p188="http://schemas.microsoft.com/office/powerpoint/2018/8/main"><p188:author id="{a1}" name="${m.author}" initials="A"/><p188:author id="{a2}" name="${m.replyAuthor}" initials="B"/></p188:authorLst>`;
    files["ppt/comments/modernComment1.xml"] =
      `${XML}<p188:cmLst xmlns:p188="http://schemas.microsoft.com/office/powerpoint/2018/8/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p188:cm id="{c1}" authorId="{a1}"><p188:txBody><a:bodyPr/><a:p><a:r><a:t>${m.text}</a:t></a:r></a:p></p188:txBody><p188:replyLst><p188:reply id="{r1}" authorId="{a2}"><p188:txBody><a:bodyPr/><a:p><a:r><a:t>${m.replyText}</a:t></a:r></a:p></p188:txBody></p188:reply></p188:replyLst></p188:cm></p188:cmLst>`;
  }
  return zipBytes(files);
}

function storedUnits(dataFolder: string, documentId: string): UnitText[] {
  const db = openDatabase(join(dataFolder, DATABASE_FILE));
  try {
    return db
      .all<{
        page: number;
        text: string;
        kind: string;
        label: string | null;
        anchors: string | null;
      }>(
        "SELECT page, text, kind, label, anchors FROM document_pages WHERE document_id = ? AND deleted_at IS NULL ORDER BY page",
        [documentId],
      )
      .map((row) => ({
        page: row.page,
        text: row.text,
        kind: row.kind as UnitKind,
        label: row.label ? (JSON.parse(row.label) as UnitLabel) : null,
        anchors: row.anchors ? (JSON.parse(row.anchors) as Anchor[]) : null,
      }));
  } finally {
    db.close();
  }
}

describe("every place in a file is read or said", () => {
  test("uncached workbook formula values are indexed in passages_fts, filled for built-in Check, and unworked formulas are reported", async () => {
    const dataFolder = await createTempDataFolder();
    const sources = await createSourceFolder();
    const seenPassages: string[] = [];
    const model = checkingModel({
      "The total is 334.": {
        reply: (call) => {
          const passages = call.results
            .filter((r) => r.tool === "search_documents")
            .flatMap((r) => shownPassages(r.text));
          for (const p of passages) seenPassages.push(p.text);
          const hit = passages.find((p) => p.text.includes("334"));
          if (hit && !call.results.some((r) => r.tool === "cite")) {
            return {
              calls: [
                {
                  tool: "cite",
                  input: { citations: [{ marker: 1, passage: hit.id, quote: "Venue\t334" }] },
                },
              ],
            };
          }
          return {
            text: hit
              ? "Verdict: supported\nExplanation: Total works out to 334. [^1]\nEvidence: [1]"
              : "Verdict: not found\nExplanation: Not in Documents.\nEvidence: []",
          };
        },
      },
    });
    const core = startCore(dataFolder, { createChatModel: () => model });
    try {
      await core.saveChatProvider({
        kind: "anthropic",
        apiKey: "sk-test",
        modelId: "claude-sonnet-4-6",
      });
      const file = await writeSourceFile(
        sources,
        "Model.xlsx",
        buildWorkbook({ includeUnworked: true }),
      );
      const [doc] = await addAndProcess(core, [file]);
      if (!doc) throw new Error("Workbook not indexed.");

      // unit.text and passages.text keep unsaved formula cells blank, and a quote made only of a worked value stays refused.
      const { pages } = await core.readDocumentText(doc.id);
      const rowsUnit = pages.find((u) => u.kind === "rows");
      expect(rowsUnit?.text).not.toContain("334");
      expect(rowsUnit?.text).not.toContain("UNCACHED_FORMULA_TAG");
      expect(
        await core.recheckCitation({
          mindId: null,
          documentId: doc.id,
          contentHash: doc.contentHash,
          pageFrom: 1,
          pageTo: 1,
          quote: "334",
        }),
      ).toMatchObject({ check: "not-found" });

      // passages_fts and passages_own_fts find worked values (including formula-only row 222) and do not index "[no saved value]".
      const db = openDatabase(join(dataFolder, DATABASE_FILE));
      try {
        expect(keywordSearch(db, "334", 5).length).toBe(1);
        expect(checkKeywordSearch(db, "334", 5).length).toBe(1);
        expect(keywordSearch(db, "UNCACHED_FORMULA_TAG", 5).length).toBe(1);
        expect(keywordSearch(db, "222", 5).length).toBe(1);
        expect(keywordSearch(db, "no saved value", 5).length).toBe(0);
      } finally {
        db.close();
      }

      // Built-in Check receives filled worked values and the worked-out header line.
      const mind = await core.createMind({ title: "Formula Check" });
      const client = await connectToMind(core, mind.id);
      writeMind(client, [note("The total is 334.")]);
      await client.settled();
      await core.checkMind({ requestId: crypto.randomUUID(), mindId: mind.id, mode: "all" });
      expect(seenPassages.some((text) => text.includes("334") && text.includes("worked out"))).toBe(
        true,
      );
      const [span] = claimSpans(readMind(client), null);
      expect(span?.check.state).toBe("supported");

      // Unworked formula is reported in unreadParts and notReadLine in both languages.
      if (!doc.unreadParts) throw new Error("Expected unreadParts for unworked formula.");
      expect(doc.unreadParts.notWorkedFormulas).toBe(1);
      expect(notReadLineOfDocument(doc)).toContain("1 formula result couldn't be worked out.");
      expect(unreadPartsText(doc.unreadParts, t("en"))).toContain(
        "1 formula result couldn’t be worked out",
      );
      expect(unreadPartsText(doc.unreadParts, t("zh-CN"))).toContain("1 个公式结果无法算出");
    } finally {
      core.close();
    }
  });

  test.each([
    { fromVersion: 46, label: "older data folder (index version 46)" },
    { fromVersion: 47, label: "version 47 index without worked values" },
  ])(
    "workbook from $label upgrades in the background without re-reading and finds worked values and other word forms",
    async ({ fromVersion }) => {
      const dataFolder = await createTempDataFolder();
      const sources = await createSourceFolder();
      const first = startCore(dataFolder);
      let docId: string;
      try {
        const file = await writeSourceFile(
          sources,
          "Upgrade.xlsx",
          buildWorkbook({
            extraRow: `<row r="7"><c r="A7" t="inlineStr"><is><t>總計 1,200 selfreported</t></is></c></row>`,
          }),
        );
        const [doc] = await addAndProcess(first, [file]);
        if (!doc) throw new Error("Workbook not indexed.");
        docId = doc.id;
      } finally {
        first.close();
      }

      // Simulate a pre-48 workbook index: Passages indexed without worked values (and, for 46,
      // raw unfolded text as an older keyword version left it).
      const db = openDatabase(join(dataFolder, DATABASE_FILE));
      try {
        db.run("UPDATE documents SET keywords_version = ? WHERE id = ?", [fromVersion, docId]);
        for (const { seq, text } of db.all<{ seq: number; text: string }>(
          "SELECT seq, text FROM passages WHERE document_id = ? AND deleted_at IS NULL",
          [docId],
        )) {
          const stale = fromVersion === 46 ? text.toLowerCase() : keywordText(text);
          for (const table of ["passages_fts", "passages_own_fts"]) {
            db.run(`DELETE FROM ${table} WHERE rowid = ?`, [BigInt(seq)]);
            db.run(`INSERT INTO ${table} (rowid, text) VALUES (?, ?)`, [BigInt(seq), stale]);
          }
        }
        expect(keywordSearch(db, "334", 5).length).toBe(0);
      } finally {
        db.close();
      }

      const second = startCore(dataFolder);
      const statuses: string[] = [];
      second.on("document.status", (doc) => statuses.push(doc.status));
      try {
        second.upgradeKeywordIndex();
        await expect
          .poll(() => {
            const checkDb = openDatabase(join(dataFolder, DATABASE_FILE));
            try {
              return checkDb.get<{ keywords_version: number }>(
                "SELECT keywords_version FROM documents WHERE id = ?",
                [docId],
              )?.keywords_version;
            } finally {
              checkDb.close();
            }
          })
          .toBe(KEYWORDS_INDEX_VERSION);

        // Background keyword upgrade must not re-read the file.
        expect(statuses).toEqual([]);
        // Worked-out formula value and alternate word forms are all searchable through the core.
        for (const query of ["334", "1200", "总计", "self-reported"]) {
          expect(
            (await second.searchPassages(query, { mode: "keyword" })).map((p) => p.documentId),
            `searchPassages(${query})`,
          ).toContain(docId);
        }
        for (const query of ["334", "1200", "总计", "self-reported"]) {
          expect(
            (await second.searchDocumentText(query)).map((m) => m.documentId),
            `searchDocumentText(${query})`,
          ).toContain(docId);
        }
      } finally {
        second.close();
      }
    },
  );

  test("Excel cell notes, threaded comments, sheet text boxes, chartsheets, and hidden sheets are read or said", async () => {
    const dataFolder = await createTempDataFolder();
    const sources = await createSourceFolder();
    const core = startCore(dataFolder);
    try {
      const fullFile = await writeSourceFile(
        sources,
        "Full.xlsx",
        buildWorkbook({
          includeHidden: true,
          includeNotes: true,
          includeThreaded: true,
          includeTextBox: true,
          chartSheet: "readable",
        }),
      );
      const emptyChartFile = await writeSourceFile(
        sources,
        "EmptyChart.xlsx",
        buildWorkbook({ chartSheet: "empty" }),
      );
      const hiddenOnlyFile = await writeSourceFile(
        sources,
        "HiddenOnly.xlsx",
        buildWorkbook({ includeHidden: true, hiddenOnly: true }),
      );
      const [fullDoc, emptyChartDoc, hiddenOnlyDoc] = await addAndProcess(core, [
        fullFile,
        emptyChartFile,
        hiddenOnlyFile,
      ]);
      if (!fullDoc || !emptyChartDoc || !hiddenOnlyDoc) throw new Error("Workbooks not indexed.");

      // Hidden-sheet-only workbook says only the hidden sheet, never that its sheets are empty.
      expect(hiddenOnlyDoc.status).toBe("no-text");
      expect(notReadLineOfDocument(hiddenOnlyDoc)).toBe('1 hidden sheet ("Secret") not read.');

      // Cell notes (legacy + threaded), sheet text box (not cell-linked), and readable chartsheet are searchable.
      expect((await core.searchDocumentText("tariffs rise next quarter")).length).toBe(1);
      expect((await core.searchDocumentText("港口费率下季度调整")).length).toBe(1);
      expect((await core.searchDocumentText("THREADED_NOTE_WORD")).length).toBe(1);
      expect((await core.searchDocumentText("4,000 deposit for the spring booking")).length).toBe(
        1,
      );
      expect((await core.searchDocumentText("SHEET_TEXTBOX_NOTE")).length).toBe(1);
      expect((await core.searchDocumentText("表格文本框说明")).length).toBe(1);
      expect((await core.searchDocumentText("CHARTSHEET_REVENUE_TITLE")).length).toBe(1);
      // Cell-linked text box is not duplicated; threaded placeholder in legacy comments is skipped.
      expect((await core.searchDocumentText("LINKED_CELL_REPEAT")).length).toBe(0);
      expect((await core.searchDocumentText("Threaded comment")).length).toBe(0);

      // Cell notes keep cell + row/column context in marks & Citations, while stored text stays the note's own.
      const pages = storedUnits(dataFolder, fullDoc.id);
      const extraUnit = pages.find((u) => u.kind === "section" && u.label?.sheet === "Visible");
      if (!extraUnit) throw new Error("Missing Visible sheet extra unit.");
      expect(extraUnit.text).not.toContain("D3");
      expect(extraUnit.text).not.toContain("Venue, September");
      expect(extraUnit.label?.comments).toEqual([
        { target: "comment1", author: "王丽华", cell: "A2", cellLabel: "Item" },
        { target: "comment2", author: "Reviewer", cell: "A1" },
        { target: "comment3", author: "Ann Lee", cell: "D3", cellLabel: "Venue, September" },
      ]);
      const bodyText = formatUnitBodyText(extraUnit);
      expect(bodyText).toContain("[comment by 王丽华 on A2: Item] 线程批注内容 THREADED_NOTE_WORD");
      expect(bodyText).toContain(
        "[comment by Reviewer on A1] Assumes harbour tariffs rise next quarter.",
      );
      expect(bodyText).toContain(
        "[comment by Ann Lee on D3: Venue, September] Includes the 4,000 deposit for the spring booking.",
      );
      const noteCited = await core.recheckCitation({
        mindId: null,
        documentId: fullDoc.id,
        contentHash: fullDoc.contentHash,
        pageFrom: extraUnit.page ?? 2,
        pageTo: extraUnit.page ?? 2,
        quote: "Includes the 4,000 deposit for the spring booking.",
      });
      expect(noteCited).toMatchObject({
        check: "found",
        location: { kind: "section", comment: { author: "Ann Lee", cell: "D3" } },
      });
      if ("location" in noteCited && noteCited.location) {
        expect(formatLocation(noteCited.location, t("en"))).toBe(
          "§ Visible, comment by Ann Lee on D3",
        );
        expect(formatLocation(noteCited.location, t("zh-CN"))).toBe(
          "§ Visible，Ann Lee 在 D3 的批注",
        );
      }
      // Rows unit stays untouched at page 1.
      expect(pages[0]?.kind).toBe("rows");
      expect(pages[0]?.page).toBe(1);

      // Hidden sheet is said in notReadLine (no longer null) and before a Check.
      if (!fullDoc.unreadParts) throw new Error("Expected unreadParts for hidden sheet.");
      expect(notReadLineOfDocument(fullDoc)).toBe('1 hidden sheet ("Secret") not read.');
      expect(
        partialUnreadNote([
          {
            id: fullDoc.id,
            name: fullDoc.name,
            reason: "parts",
            extension: null,
            documentId: fullDoc.id,
            pages: [],
            parts: fullDoc.unreadParts,
          },
        ]),
      ).toContain('1 hidden sheet ("Secret") not read');

      // Chart-only sheet with nothing to take is reported in unreadParts and notReadLine in en & zh-CN.
      if (!emptyChartDoc.unreadParts) throw new Error("Expected unreadParts for empty chartsheet.");
      expect(emptyChartDoc.unreadParts.chartSheets).toEqual(["ChartTab"]);
      expect(notReadLineOfDocument(emptyChartDoc)).toBe('1 chart sheet ("ChartTab") not read.');
      expect(unreadPartsText(emptyChartDoc.unreadParts, t("en"))).toBe(
        "the chart sheet “ChartTab” wasn’t read",
      );
      expect(unreadPartsText(emptyChartDoc.unreadParts, t("zh-CN"))).toBe(
        "图表工作表“ChartTab”未读取",
      );
      expect(
        unreadPartsCounts(
          [
            {
              id: emptyChartDoc.id,
              name: emptyChartDoc.name,
              reason: "parts",
              extension: null,
              documentId: emptyChartDoc.id,
              pages: [],
              parts: emptyChartDoc.unreadParts,
            },
          ],
          t("en"),
        ),
      ).toEqual(["1 chart sheet wasn’t read"]);
    } finally {
      core.close();
    }
  });

  test("PDF FreeText annotations are read with author as comments, cited as comments, and marked for agents", async () => {
    const dataFolder = await createTempDataFolder();
    const sources = await createSourceFolder();
    const core = startCore(dataFolder);
    try {
      const pdfFile = await writeSourceFile(
        sources,
        "Annotated.pdf",
        buildPdf([
          {
            lines: ["Plain body statement on page one."],
            marks: [
              {
                subtype: "FreeText",
                rect: [50, 500, 300, 540],
                title: "Reviewer",
                contents: "PDF_FREETEXT_COMMENT",
              },
              {
                subtype: "FreeText",
                rect: [50, 450, 300, 490],
                contents: "ANONYMOUS_FREETEXT_NOTE",
              },
            ],
          },
        ]),
      );
      const [doc] = await addAndProcess(core, [pdfFile]);
      if (!doc) throw new Error("PDF not indexed.");

      expect((await core.searchDocumentText("PDF_FREETEXT_COMMENT")).length).toBe(1);
      expect((await core.searchDocumentText("ANONYMOUS_FREETEXT_NOTE")).length).toBe(1);

      const pages = storedUnits(dataFolder, doc.id);
      const page1 = pages[0];
      if (!page1) throw new Error("Missing PDF page 1.");
      expect(page1.label?.comments).toEqual([
        { target: "comment1", author: "Reviewer" },
        { target: "comment2", author: null },
      ]);
      const marker = markedPassage(
        {
          seq: 1,
          passageId: "p1",
          documentId: doc.id,
          documentName: doc.name,
          documentKind: "pdf",
          contentHash: doc.contentHash,
          position: 0,
          pageFrom: 1,
          pageTo: 1,
          windowFrom: 0,
          windowTo: 0,
          text: page1.text,
        },
        () => [page1],
      );
      const marked = marker?.(page1.text, 0);
      expect(marked).toContain("[comment by Reviewer] PDF_FREETEXT_COMMENT");
      expect(marked).toContain("[comment] ANONYMOUS_FREETEXT_NOTE");
      const citedMarked = marker?.(
        page1.text.replace("PDF_FREETEXT_COMMENT", "[:1.1ab] PDF_FREETEXT_COMMENT"),
        0,
      );
      expect(citedMarked).toContain("[:1.1ab] [comment by Reviewer] PDF_FREETEXT_COMMENT");

      // Citation location labels the FreeText quote as a comment by its author in both languages.
      const cited = await core.recheckCitation({
        mindId: null,
        documentId: doc.id,
        contentHash: doc.contentHash,
        pageFrom: 1,
        pageTo: 1,
        quote: "PDF_FREETEXT_COMMENT",
      });
      expect(cited).toMatchObject({
        check: "found",
        location: { kind: "page", from: 1, to: 1, comment: { author: "Reviewer" } },
      });
      if ("location" in cited && cited.location) {
        expect(formatLocation(cited.location, t("en"))).toBe("p. 1, comment by Reviewer");
        expect(englishLocation(cited.location)).toBe("p. 1, comment by Reviewer");
        expect(formatLocation(cited.location, t("zh-CN"))).toBe("第 1 页，Reviewer 的批注");
      }
    } finally {
      core.close();
    }
  });

  test("range-based comment marks preserve attribution on continuation Passages and identical body words", async () => {
    const dataFolder = await createTempDataFolder();
    const sources = await createSourceFolder();
    const seenPassages: string[] = [];
    const model = checkingModel({
      "The late clause says TAIL_MARKER_99.": {
        reply: (call) => {
          for (const r of call.results.filter((each) => each.tool === "search_documents")) {
            for (const p of shownPassages(r.text)) seenPassages.push(p.text);
          }
          return { text: "Verdict: unsupported\nExplanation: Only in a comment.\nEvidence: []" };
        },
      },
    });
    const core = startCore(dataFolder, { createChatModel: () => model });
    try {
      await core.saveChatProvider({
        kind: "anthropic",
        apiKey: "sk-test",
        modelId: "claude-sonnet-4-6",
      });
      const longComment = `${Array.from({ length: 120 }, (_, i) => `Sentence ${i + 1} explains reviewer feedback about schedule terms.`).join(" ")} Final sentence mentions TAIL_MARKER_99.`;
      const pdfFile = await writeSourceFile(
        sources,
        "LongAndSame.pdf",
        buildPdf([
          {
            lines: ["Approved."],
            marks: [
              {
                subtype: "FreeText",
                rect: [50, 500, 300, 540],
                title: "Reviewer",
                contents: "Approved.",
              },
              {
                subtype: "FreeText",
                rect: [50, 420, 300, 460],
                title: "Editor",
                contents: longComment,
              },
            ],
          },
        ]),
      );
      const [doc] = await addAndProcess(core, [pdfFile]);
      if (!doc) throw new Error("PDF not indexed.");
      const units = storedUnits(dataFolder, doc.id);
      const page1 = units[0];
      if (!page1) throw new Error("Missing page 1.");

      // Body "Approved." stays unmarked; only the anchored comment "Approved." gets marked.
      const whole = formatUnitBodyText(page1);
      expect(whole.startsWith("Approved.\n\n[comment by Reviewer] Approved.")).toBe(true);

      // A later Passage starting inside the long comment still starts with [comment by Editor].
      const hits = await core.searchPassages("TAIL_MARKER_99", {
        mode: "keyword",
        documentIds: [doc.id],
      });
      const tailPassage = hits.find(
        (p) => p.text.includes("TAIL_MARKER_99") && !p.text.includes("Sentence 1 "),
      );
      if (!tailPassage) throw new Error("Expected a continuation Passage inside the long comment.");
      const hostedMarked = markedPassage(
        {
          ...tailPassage,
          seq: 1,
          documentKind: "pdf",
          contentHash: doc.contentHash,
          windowFrom: 0,
          windowTo: 0,
        },
        () => [page1],
      )?.(tailPassage.text, 0);
      expect(hostedMarked?.startsWith("[comment by Editor] ")).toBe(true);

      // Built-in Check (`citations.ts:show`) also marks the continuation Passage at its start.
      const mind = await core.createMind({ title: "Long Comment Check" });
      const client = await connectToMind(core, mind.id);
      writeMind(client, [note("The late clause says TAIL_MARKER_99.")]);
      await client.settled();
      await core.checkMind({ requestId: crypto.randomUUID(), mindId: mind.id, mode: "all" });
      expect(
        seenPassages.some(
          (text) =>
            text.includes("TAIL_MARKER_99") &&
            text.includes("[comment by Editor]") &&
            !text.includes("Sentence 1 "),
        ),
      ).toBe(true);
    } finally {
      core.close();
    }
  });

  test("Word charts are read; substantive Word headers are reported while page numbers, dates, and repeated titles stay silent", async () => {
    const dataFolder = await createTempDataFolder();
    const sources = await createSourceFolder();
    const core = startCore(dataFolder);
    try {
      const substantive = await writeSourceFile(
        sources,
        "Substantive.docx",
        buildDocx({
          title: "Annual Harbour Report",
          header: "NORTHERN PORT — LIABILITY CAP 50000",
          chartTitle: "WORD_EMBEDDED_CHART_TITLE 季度营收图",
        }),
      );
      const trivialPage = await writeSourceFile(
        sources,
        "TrivialPage.docx",
        buildDocx({ title: "Annual Harbour Report", header: "Page 3 of 12" }),
      );
      const trivialZhPage = await writeSourceFile(
        sources,
        "TrivialZhPage.docx",
        buildDocx({ title: "年度港口报告", header: "第 2 页 共 10 页" }),
      );
      const trivialDate = await writeSourceFile(
        sources,
        "TrivialDate.docx",
        buildDocx({ title: "Annual Harbour Report", header: "January 15, 2026" }),
      );
      const trivialTitle = await writeSourceFile(
        sources,
        "TrivialTitle.docx",
        buildDocx({
          title: "Annual Harbour Report",
          header: "Annual Harbour Report | 2026-01-15 | Page 4",
        }),
      );

      const docs = await addAndProcess(core, [
        substantive,
        trivialPage,
        trivialZhPage,
        trivialDate,
        trivialTitle,
      ]);
      const [subDoc, ...trivialDocs] = docs;
      if (!subDoc) throw new Error("Word doc not indexed.");

      // Word embedded chart is searchable (English and Chinese); header text stays unread.
      expect((await core.searchDocumentText("WORD_EMBEDDED_CHART_TITLE")).length).toBe(1);
      expect((await core.searchDocumentText("季度营收图")).length).toBe(1);
      expect((await core.searchDocumentText("LIABILITY CAP 50000")).length).toBe(0);

      // Substantive header is reported in unreadParts and notReadLine (en & zh-CN).
      if (!subDoc.unreadParts) throw new Error("Expected unreadParts for substantive Word header.");
      expect(subDoc.unreadParts.headers).toBe(true);
      expect(notReadLineOfDocument(subDoc)).toBe(
        "The page header, the line repeated at the top of its pages, wasn't read.",
      );
      expect(unreadPartsText(subDoc.unreadParts, t("en"))).toBe("page headers weren’t read");
      expect(unreadPartsText(subDoc.unreadParts, t("zh-CN"))).toBe("页眉未读取");

      // Trivial headers (page number, Chinese page number, date, repeated title + date + page) stay silent.
      for (const doc of trivialDocs) {
        expect(doc.unreadParts, doc.name).toBeNull();
        expect(notReadLineOfDocument(doc), doc.name).toBeNull();
      }
    } finally {
      core.close();
    }
  });

  test("PowerPoint comments are read with author (not in slide blocks) and non-empty slide footers are reported", async () => {
    const dataFolder = await createTempDataFolder();
    const sources = await createSourceFolder();
    const core = startCore(dataFolder);
    try {
      const withFooter = await writeSourceFile(
        sources,
        "DeckWithFooter.pptx",
        buildDeck({
          commentAuthor: "陈明",
          commentText: "PPTX_SLIDE_COMMENT 幻灯片批注内容",
          modernReplies: {
            author: "Alice",
            text: "MODERN_PARENT_COMMENT",
            replyAuthor: "Bob",
            replyText: "MODERN_REPLY_COMMENT",
          },
          footer: "INTERNAL_SLIDE_FOOTER",
        }),
      );
      const emptyFooter = await writeSourceFile(
        sources,
        "DeckPlain.pptx",
        buildDeck({ footer: "   " }),
      );
      const [deckDoc, plainDoc] = await addAndProcess(core, [withFooter, emptyFooter]);
      if (!deckDoc || !plainDoc) throw new Error("Decks not indexed.");

      // Comment and modern comment replies are searchable; footer stays unread and is reported.
      expect((await core.searchDocumentText("PPTX_SLIDE_COMMENT")).length).toBe(1);
      expect((await core.searchDocumentText("幻灯片批注内容")).length).toBe(1);
      expect((await core.searchDocumentText("MODERN_PARENT_COMMENT")).length).toBe(1);
      expect((await core.searchDocumentText("MODERN_REPLY_COMMENT")).length).toBe(1);
      expect((await core.searchDocumentText("INTERNAL_SLIDE_FOOTER")).length).toBe(0);

      const deckUnits = storedUnits(dataFolder, deckDoc.id);
      const deckSlide = deckUnits[0];
      if (!deckSlide) throw new Error("Missing slide 1 unit.");
      const deckBody = formatUnitBodyText(deckSlide);
      const parentPos = deckBody.indexOf("[comment by Alice] MODERN_PARENT_COMMENT");
      const replyPos = deckBody.indexOf("[comment by Bob] MODERN_REPLY_COMMENT");
      expect(parentPos).toBeGreaterThan(-1);
      expect(replyPos).toBeGreaterThan(parentPos);

      if (!deckDoc.unreadParts) throw new Error("Expected unreadParts for slide footers.");
      expect(deckDoc.unreadParts.slideFooters).toBe(true);
      expect(notReadLineOfDocument(deckDoc)).toBe("Its slide footers weren't read.");
      expect(unreadPartsText(deckDoc.unreadParts, t("en"))).toBe("slide footers weren’t read");
      expect(unreadPartsText(deckDoc.unreadParts, t("zh-CN"))).toBe("幻灯片页脚未读取");
      expect(plainDoc.unreadParts).toBeNull();

      // Comment is NOT in SlideOutline.blocks (so deck file-check never takes it for the slide's statement).
      const extracted = await extractPptx(
        buildDeck({ commentAuthor: "陈明", commentText: "PPTX_SLIDE_COMMENT" }),
      );
      expect(extracted.slides[0]?.blocks.flat().join(" ")).not.toContain("PPTX_SLIDE_COMMENT");
      expect(extracted.units[0]?.label?.comments).toEqual([{ target: "comment1", author: "陈明" }]);

      // Citation location labels slide comment with its author in en and zh-CN.
      const cited = await core.recheckCitation({
        mindId: null,
        documentId: deckDoc.id,
        contentHash: deckDoc.contentHash,
        pageFrom: 1,
        pageTo: 1,
        quote: "PPTX_SLIDE_COMMENT",
      });
      expect(cited).toMatchObject({
        check: "found",
        location: { kind: "slide", from: 1, to: 1, comment: { author: "陈明" } },
      });
      if ("location" in cited && cited.location) {
        expect(formatLocation(cited.location, t("en"))).toBe("slide 1, comment by 陈明");
        expect(formatLocation(cited.location, t("zh-CN"))).toBe("第 1 张幻灯片，陈明 的批注");
      }
    } finally {
      core.close();
    }
  });

  test("citations and highlights keep their places across the version 47 re-read", async () => {
    const dataFolder = await createTempDataFolder();
    const sources = await createSourceFolder();
    const first = startCore(dataFolder);
    let pdfId = "";
    let docxId = "";
    let pptxId = "";
    let xlsxId = "";
    let hashes: Record<string, string> = {};
    try {
      const [pdfDoc, docxDoc, pptxDoc, xlsxDoc] = await addAndProcess(first, [
        await writeSourceFile(
          sources,
          "Keep.pdf",
          buildPdf([
            {
              lines: ["Harbour traffic rose twelve percent in spring."],
              marks: [
                {
                  subtype: "FreeText",
                  rect: [50, 500, 300, 540],
                  contents: "NEW_FREETEXT",
                },
              ],
            },
          ]),
        ),
        await writeSourceFile(
          sources,
          "Keep.docx",
          buildDocx({
            title: "Harbour Review",
            body: "Berth capacity reached forty vessels per week.",
            chartTitle: "NEW_WORD_CHART",
          }),
        ),
        await writeSourceFile(
          sources,
          "Keep.pptx",
          buildDeck({ commentAuthor: "Reviewer", commentText: "NEW_SLIDE_COMMENT" }),
        ),
        await writeSourceFile(
          sources,
          "Keep.xlsx",
          buildWorkbook({ includeNotes: true, includeTextBox: true }),
        ),
      ]);
      if (!pdfDoc || !docxDoc || !pptxDoc || !xlsxDoc) throw new Error("Documents not indexed.");
      pdfId = pdfDoc.id;
      docxId = docxDoc.id;
      pptxId = pptxDoc.id;
      xlsxId = xlsxDoc.id;
      hashes = {
        pdf: pdfDoc.contentHash,
        docx: docxDoc.contentHash,
        pptx: pptxDoc.contentHash,
        xlsx: xlsxDoc.contentHash,
      };
      await first.createAnnotation({
        documentId: pdfId,
        colour: "yellow",
        parts: [{ unit: 1, text: "Harbour traffic rose twelve percent" }],
      });
      await first.createAnnotation({
        documentId: docxId,
        colour: "yellow",
        parts: [{ unit: 1, text: "Berth capacity reached forty vessels" }],
      });
      await first.createAnnotation({
        documentId: pptxId,
        colour: "yellow",
        parts: [{ unit: 1, text: "Harbour Deck" }],
      });
      await first.createAnnotation({
        documentId: xlsxId,
        colour: "yellow",
        parts: [{ unit: 1, text: "Item\t111" }],
      });
    } finally {
      first.close();
    }

    // Stamp documents back to version 46 and drop worked values from the workbook index so
    // reopening exercises the re-read path where Passages stay the same.
    const db = openDatabase(join(dataFolder, DATABASE_FILE));
    try {
      db.run("UPDATE documents SET processing_version = 46, keywords_version = 46");
      for (const { seq, text } of db.all<{ seq: number; text: string }>(
        "SELECT seq, text FROM passages WHERE document_id = ? AND deleted_at IS NULL",
        [xlsxId],
      )) {
        const plain = keywordText(text);
        db.run("DELETE FROM passages_fts WHERE rowid = ?", [BigInt(seq)]);
        db.run("DELETE FROM passages_own_fts WHERE rowid = ?", [BigInt(seq)]);
        db.run("INSERT INTO passages_fts (rowid, text) VALUES (?, ?)", [BigInt(seq), plain]);
        db.run("INSERT INTO passages_own_fts (rowid, text) VALUES (?, ?)", [BigInt(seq), plain]);
      }
    } finally {
      db.close();
    }

    const second = startCore(dataFolder);
    try {
      second.upgradeKeywordIndex();
      await expect
        .poll(() => {
          const checkDb = openDatabase(join(dataFolder, DATABASE_FILE));
          try {
            return checkDb
              .all<{ processing_version: number; keywords_version: number }>(
                "SELECT processing_version, keywords_version FROM documents",
              )
              .every(
                (r) =>
                  r.processing_version === PROCESSING_VERSION &&
                  r.keywords_version === KEYWORDS_INDEX_VERSION,
              );
          } finally {
            checkDb.close();
          }
        })
        .toBe(true);
      expect(
        (await second.searchPassages("334", { mode: "keyword" })).map((p) => p.documentId),
      ).toContain(xlsxId);

      for (const [id, hash, quote] of [
        [pdfId, hashes.pdf ?? "", "Harbour traffic rose twelve percent"],
        [docxId, hashes.docx ?? "", "Berth capacity reached forty vessels"],
        [pptxId, hashes.pptx ?? "", "Harbour Deck"],
        [xlsxId, hashes.xlsx ?? "", "Item\t111"],
      ] as const) {
        expect(
          await second.recheckCitation({
            mindId: null,
            documentId: id,
            contentHash: hash,
            pageFrom: 1,
            pageTo: 1,
            quote,
          }),
        ).toMatchObject({ check: "found" });
        const highlights = await second.listAnnotations(id);
        expect(highlights).toHaveLength(1);
        expect(highlights[0]?.missing).toBe(false);
      }
    } finally {
      second.close();
    }
  });

  test("extractors expose expected metadata in one pass", async () => {
    const docx = await extractDocx(
      buildDocx({ title: "Unpaid Invoices", header: "Paid", chartTitle: "Sales" }),
    );
    expect(docx.unreadHeaders).toBe(true);
    expect(docx.units.map((u) => u.text).join("\n")).toContain("Sales");

    const civilDocx = await extractDocx(buildDocx({ title: "Report", header: "CIVIL" }));
    expect(civilDocx.unreadHeaders).toBe(true);

    // Malformed docProps/core.xml must not abort extraction when a header is present.
    const brokenCoreDocx = zipBytes({
      "[Content_Types].xml": `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>`,
      "_rels/.rels": `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
      "word/_rels/document.xml.rels": `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdH1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/></Relationships>`,
      "word/document.xml": `${XML}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:r><w:t>Body text survives malformed core properties.</w:t></w:r></w:p><w:sectPr><w:headerReference w:type="default" r:id="rIdH1"/></w:sectPr></w:body></w:document>`,
      "word/header1.xml": `${XML}<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>NORTHERN PORT NOTICE</w:t></w:r></w:p></w:hdr>`,
      "docProps/core.xml": "<!DOCTYPE broken><cp:coreProperties>",
    });
    const survived = await extractDocx(brokenCoreDocx);
    expect(survived.units.map((u) => u.text).join("\n")).toContain(
      "Body text survives malformed core properties.",
    );
    expect(survived.unreadHeaders).toBe(true);

    const xlsx = await extractXlsx(buildWorkbook({ includeNotes: true, chartSheet: "empty" }));
    expect(xlsx.workbook.chartSheetsNotRead).toEqual(["ChartTab"]);
    expect(
      notReadLineOfParts({ hiddenSheets: [], rowsCut: [], sheetsNotRead: [], headers: true }),
    ).toBe("The page header, the line repeated at the top of its pages, wasn't read.");
  });
});
