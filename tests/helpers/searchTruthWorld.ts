/**
 * Seeded Library generator and ground-truth table for the search truth walk.
 *
 * Each seed produces a realistic multi-format Library — Word (.docx), PDF (.pdf), workbook (.xlsx),
 * slides (.pptx), Markdown (.md), Transcript (.vtt), and a Note (Mind) — across English, Chinese,
 * and mixed text, plus decoy Documents with overlapping everyday vocabulary so ranking matters.
 * Every planted fact records its exact ground truth: which item holds it and on which page, slide,
 * sheet, or row.
 */
import type { JSONContent } from "@tiptap/core";
import { note } from "./minds";
import { xlsxPackage } from "./office";
import { buildPdf } from "./pdf";
import { para, pptxOf, sp, txBody, xfrm } from "./pptx";
import type { random } from "./random";
import {
  commented,
  escapeXml,
  noteMark,
  paragraph,
  wordFile,
  note as wordFootnote,
  table as wordTable,
} from "./word";

type Random = ReturnType<typeof random>;

const REL_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const rel = (id: string, type: string, target: string) =>
  `<Relationship Id="${id}" Type="${REL_NS}/${type}" Target="${target}"/>`;

import { withParts } from "./workbookParts";

export type TargetKind =
  | "word"
  | "pdf"
  | "workbook"
  | "slides"
  | "markdown"
  | "transcript"
  | "note";

export type FactCategory =
  | "name"
  | "number-commas"
  | "number-wan"
  | "number-percent"
  | "date"
  | "leading-zero"
  | "zh-2"
  | "zh-3"
  | "zh-4"
  | "brackets-fullwidth"
  | "pdf-hyphen-split"
  | "table-cell"
  | "comment"
  | "footnote";

export type TruthPlace =
  | { kind: "page"; page: number }
  | { kind: "sheet"; sheet: string; row?: number }
  | { kind: "any" };

export interface PlantedFact {
  id: string;
  category: FactCategory;
  written: string;
  queries: string[];
  target: TargetKind;
  place: TruthPlace;
  isNote?: boolean;
  /** Optional check sentence using this fact, for Check's first search. */
  claimSentence?: string;
}

export interface SeededFile {
  target: Exclude<TargetKind, "note">;
  fileName: string;
  bytes: string | Uint8Array;
}

export interface SearchTruthWorld {
  seed: number;
  files: SeededFile[];
  decoys: { fileName: string; contents: string }[];
  noteTitle: string;
  noteBlocks: JSONContent[];
  facts: PlantedFact[];
  absentQueries: string[];
  /** Distinct values used in lifecycle Step 5 mutations. */
  lifecycle: {
    updatedWordFact: string;
    updatedWordBody: Buffer;
    renamedDocNewName: string;
    noteEditedFact: string;
    noteOriginalFact: string;
    wallSecret: string;
    wallDocName: string;
    wallDocContents: string;
    restartFacts: { fileName: string; fact: string; contents: string }[];
  };
}

const EN_NAMES = [
  "Alden Vermeer",
  "Corinne Halstead",
  "Bramwell Okafor",
  "Maren Lindqvist",
  "Tamsin Gallagher",
  "Gideon Fairweather",
];
const ZH_NAMES = ["陈志明", "林书瑶", "周启航", "许嘉禾", "沈明轩", "唐婉清"];
const HYPHEN_WORDS = [
  ["harbour", "master"],
  ["water", "front"],
  ["inter", "national"],
  ["ship", "building"],
  ["break", "water"],
  ["under", "writing"],
] as const;
const ZH_2 = ["疏浚", "泊位", "锚地", "拖轮", "驳船", "栈桥"];
const ZH_3 = ["核算组", "保税区", "清关行", "调度室", "装卸队", "引航站"];
const ZH_4 = ["航道疏浚", "财务报表", "跨境结算", "港口吞吐", "资产核验", "年度审计"];
const BRACKET_TERMS = [
  { written: "（华东保税区）", queries: ["华东保税区", "（华东保税区）"] },
  { written: "【临港专项台账】", queries: ["临港专项台账", "【临港专项台账】"] },
  { written: "（ＦＩＮＡＮＣＥ）", queries: ["FINANCE", "ＦＩＮＡＮＣＥ"] },
  { written: "[Quay-North-7]", queries: ["Quay-North-7"] },
  { written: "（１２８９０）", queries: ["12890", "（１２８９０）"] },
] as const;

const pickUnique = <T>(rng: Random, pool: readonly T[], count: number): T[] => {
  const copy = [...pool];
  const out: T[] = [];
  while (out.length < count && copy.length > 0) {
    const idx = Math.floor(rng.next() * copy.length);
    const [picked] = copy.splice(idx, 1);
    if (picked !== undefined) out.push(picked);
  }
  return out;
};

const randInt = (rng: Random, lo: number, hi: number) =>
  lo + Math.floor(rng.next() * (hi - lo + 1));

function buildWorkbookWithComment(opts: {
  summarySheet: string;
  zhSheet: string;
  numberCommas: string;
  numberRaw: number;
  percentVal: number;
  percentFmt: string;
  leadingZero: string;
  tableCellWord: string;
  cellNoteText: string;
  zh2: string;
  zh4: string;
  numberWan: string;
  dateText: string;
}): Buffer {
  const strings: string[] = [];
  const addStr = (s: string) => {
    strings.push(`<si><t xml:space="preserve">${escapeXml(s)}</t></si>`);
    return strings.length - 1;
  };
  const sCell = (ref: string, text: string) => `<c r="${ref}" t="s"><v>${addStr(text)}</v></c>`;

  // Summary sheet: row 1 headers, row 2 comma figure + percent, row 3 leading-zero code + table word,
  // row 4 uncached SUM formula (worked value only, no <v>!).
  const summaryXml =
    `<sheetData>` +
    `<row r="1">${sCell("A1", "Item")}${sCell("B1", "Amount")}${sCell("C1", "Rate")}${sCell("D1", "Code")}</row>` +
    `<row r="2">${sCell("A2", "Harbour total")}<c r="B2" s="1"><v>${opts.numberRaw}</v></c><c r="C2" s="2"><v>${opts.percentVal}</v></c>${sCell("D2", opts.leadingZero)}</row>` +
    `<row r="3">${sCell("A3", opts.tableCellWord)}<c r="B3" s="1"><v>4500</v></c><c r="C3" s="2"><v>0.05</v></c>${sCell("D3", "REF-01")}</row>` +
    `<row r="4">${sCell("A4", "Computed grand total")}<c r="B4" s="1"><f>SUM(B2:B3)</f></c></row>` +
    `</sheetData>`;

  // Chinese sheet: row 1 headers, row 2 zh2 + wan + date, row 3 zh4
  const zhXml =
    `<sheetData>` +
    `<row r="1">${sCell("A1", "项目")}${sCell("B1", "规模")}${sCell("C1", "日期")}</row>` +
    `<row r="2">${sCell("A2", opts.zh2)}${sCell("B2", opts.numberWan)}${sCell("C2", opts.dateText)}</row>` +
    `<row r="3">${sCell("A3", opts.zh4)}${sCell("B3", "88.0万")}${sCell("C3", "2026-01-15")}</row>` +
    `</sheetData>`;

  const commentsXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<comments xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<authors><author>Reviewer</author></authors>` +
    `<commentList><comment ref="B2" authorId="0"><text><r><t>${escapeXml(opts.cellNoteText)}</t></r></text></comment></commentList>` +
    `</comments>`;

  return xlsxPackage({
    sheets: [
      {
        name: opts.summarySheet,
        xml: summaryXml,
        rels: rel("rIdC", "comments", "../comments1.xml"),
      },
      {
        name: opts.zhSheet,
        xml: zhXml,
      },
    ],
    styles:
      `<numFmts count="2">` +
      `<numFmt numFmtId="164" formatCode="#,##0"/>` +
      `<numFmt numFmtId="165" formatCode="${escapeXml(opts.percentFmt)}"/>` +
      `</numFmts>` +
      `<cellXfs count="3"><xf numFmtId="0"/><xf numFmtId="164" applyNumberFormat="1"/><xf numFmtId="165" applyNumberFormat="1"/></cellXfs>`,
    sharedStrings: strings,
    parts: [{ name: "xl/comments1.xml", data: commentsXml }],
  });
}

function buildSlidesWithComment(opts: {
  slide1Title: string;
  nameText: string;
  wanText: string;
  bracketText: string;
  slide2Title: string;
  slide2Body: string;
  slideComment: string;
}): Buffer {
  const commentAuthorsXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<p:cmAuthorLst xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">` +
    `<p:cmAuthor id="0" name="Analyst" initials="A" lastIdx="1" clrIdx="0"/>` +
    `</p:cmAuthorLst>`;
  const slide2CommentXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<p:cmLst xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">` +
    `<p:cm authorId="0" dt="2026-04-01T09:00:00.000" idx="1"><p:pos x="100" y="100"/><p:text>${escapeXml(opts.slideComment)}</p:text></p:cm>` +
    `</p:cmLst>`;

  const base = pptxOf({
    slides: [
      {
        shapes: [
          sp({
            id: 2,
            name: "Title 1",
            spPr: xfrm(457200, 274638, 8229600, 900000),
            body: txBody(para(escapeXml(opts.slide1Title))),
          }),
          sp({
            id: 3,
            name: "Body 1",
            spPr: xfrm(457200, 1400000, 8229600, 2800000),
            body: txBody(
              [
                para(escapeXml(`Lead analyst: ${opts.nameText}.`)),
                para(escapeXml(`季度回款达到 ${opts.wanText}，归属 ${opts.bracketText}。`)),
              ].join(""),
            ),
          }),
        ].join(""),
      },
      {
        shapes: [
          sp({
            id: 2,
            name: "Title 2",
            spPr: xfrm(457200, 274638, 8229600, 900000),
            body: txBody(para(escapeXml(opts.slide2Title))),
          }),
          sp({
            id: 3,
            name: "Body 2",
            spPr: xfrm(457200, 1400000, 8229600, 2800000),
            body: txBody(para(escapeXml(opts.slide2Body))),
          }),
        ].join(""),
        rels: rel("rIdC", "comments", "../comments/comment1.xml"),
      },
    ],
    parts: [
      { name: "ppt/commentAuthors.xml", data: commentAuthorsXml },
      { name: "ppt/comments/comment1.xml", data: slide2CommentXml },
    ],
  });
  return withParts(base, {
    "ppt/_rels/presentation.xml.rels": (xml) =>
      xml.replace(
        "</Relationships>",
        `${rel("rIdCA", "commentAuthors", "commentAuthors.xml")}</Relationships>`,
      ),
  });
}

/** Builds a complete seeded world with all 7 kinds and exact ground truth. */
export function buildSearchTruthWorld(seed: number, rng: Random): SearchTruthWorld {
  const [enName1 = "Alden Vermeer", enName2 = "Corinne Halstead", enName3 = "Bramwell Okafor"] =
    pickUnique(rng, EN_NAMES, 3);
  const [zhName1 = "陈志明", zhName2 = "林书瑶"] = pickUnique(rng, ZH_NAMES, 2);
  const [hypLeft, hypRight] = rng.pick(HYPHEN_WORDS);
  const hypWhole = `${hypLeft}${hypRight}`;

  const [zh2a = "疏浚", zh2b = "泊位"] = pickUnique(rng, ZH_2, 2);
  const [zh3a = "核算组", zh3b = "保税区"] = pickUnique(rng, ZH_3, 2);
  const [zh4a = "航道疏浚", zh4b = "财务报表"] = pickUnique(rng, ZH_4, 2);
  const [bracketA, bracketB] = pickUnique(rng, BRACKET_TERMS, 2);

  // Distinct per-seed numeric values so each planted number uniquely identifies its target.
  const commaRaw = 1_100_000 + randInt(rng, 10_000, 890_000) + (seed % 97);
  const commaFormatted = commaRaw.toLocaleString("en-US");
  const commaPlain = String(commaRaw);
  const workedSumRaw = commaRaw + 4500;
  const workedSumFormatted = workedSumRaw.toLocaleString("en-US");
  const plainRaw = 2_200_000 + randInt(rng, 10_000, 650_000) + (seed % 89);
  const plainWritten = String(plainRaw);
  const plainCommas = plainRaw.toLocaleString("en-US");

  const wanDigits = `${110 + randInt(rng, 5, 85)}.${randInt(rng, 1, 9)}`;
  const wanWritten = `${wanDigits}万`;

  const pctWhole = `${11 + randInt(rng, 1, 25)}.${randInt(rng, 1, 9)}`;
  const pctWritten = `${pctWhole}%`;
  const pctRaw = Number(pctWhole) / 100;

  const dayNum = randInt(rng, 10, 28);
  const monthNum = randInt(rng, 1, 9);
  const day = String(dayNum).padStart(2, "0");
  const month = String(monthNum).padStart(2, "0");
  const dateIso = `2026-${month}-${day}`;
  const dateZh = `2026年${monthNum}月${dayNum}日`;

  const codeWord = `00${randInt(rng, 1011, 8988)}`;
  const codeBook = `00${randInt(rng, 1011, 8988)}`;
  const codeNote = `00${randInt(rng, 1011, 8988)}`;
  const codeVtt = `00${randInt(rng, 1011, 8988)}`;

  const wordTableToken = `QuayCell${seed}A`;
  const wordCommentToken = `CommentAudit${seed}W`;
  const wordFootnoteToken = `FootnoteClause${seed}F`;
  const pdfFreeTextToken = `PdfNote${seed}P`;
  const pdfTableToken = `PdfCell${seed}T`;
  const bookTableToken = `SheetCell${seed}X`;
  const bookCommentToken = `CellNote${seed}B`;
  const slideBodyToken = `DeckLine${seed}S`;
  const slideCommentToken = `SlideRemark${seed}C`;
  const mdTableToken = `MdCell${seed}M`;
  const vttUniqueToken = `CallBrief${seed}V`;
  const noteUniqueToken = `NoteEntry${seed}N`;

  // 1. Word (.docx): name, table cell, comment, footnote, leading-zero code, comma number
  const wordComment = commented(
    1,
    "Auditor",
    `Audit remark ${wordCommentToken} confirmed.`,
    `<w:r><w:t xml:space="preserve">Contract clause reviewed by ${enName1}.</w:t></w:r>`,
  );
  const wordBytes = wordFile({
    body: [
      paragraph(`Harbour Agreement ${seed}`),
      paragraph(wordComment.inline),
      paragraph(
        `<w:r><w:t xml:space="preserve">Reference code ${codeWord} applies to total ${commaFormatted}.</w:t></w:r>${noteMark("footnote", 1)}`,
      ),
      wordTable([
        ["Berth", "Reference", "Status"],
        [wordTableToken, codeWord, "Verified"],
      ]),
    ].join(""),
    comments: wordComment.comment,
    footnotes: wordFootnote("footnote", 1, [`Footnote detail ${wordFootnoteToken} on clause 4.`]),
  });

  // 2. PDF (.pdf, 2 pages): page 1 hyphen-broken words (single & compound) + FreeText comment + date;
  //    page 2 table + continuous Chinese sentence with 2/3/4-char terms and Chinese date.
  const pdfBytes = buildPdf([
    {
      lines: [
        `Harbour Inspection Brief ${seed}`,
        `The ${hypLeft}-`,
        `${hypRight} signed off self-`,
        `reported ledger on ${dateIso}.`,
      ],
      marks: [
        {
          subtype: "FreeText",
          rect: [72, 620, 320, 650],
          contents: `Inspector annotation ${pdfFreeTextToken}.`,
          title: "Inspector",
        },
      ],
    },
    {
      placed: [
        { text: "Sector", x: 72, y: 700 },
        { text: "Metric", x: 240, y: 700 },
        { text: pdfTableToken, x: 72, y: 675 },
        { text: "940 tons", x: 240, y: 675 },
      ],
      chineseLines: [`二期项目于${dateZh}交由${zh3a}办理${zh4a}专项归档。`],
    },
  ]);

  // 3. Workbook (.xlsx, 2 sheets): English Summary + Chinese 明细表 + cell note
  const summarySheet = "Summary";
  const zhSheet = "明细表";
  const workbookBytes = buildWorkbookWithComment({
    summarySheet,
    zhSheet,
    numberCommas: commaFormatted,
    numberRaw: commaRaw,
    percentVal: pctRaw,
    percentFmt: "0.0%",
    leadingZero: codeBook,
    tableCellWord: bookTableToken,
    cellNoteText: `Workbook remark ${bookCommentToken} verified.`,
    zh2: zh2a,
    zh4: zh4b,
    numberWan: wanWritten,
    dateText: dateIso,
  });

  // 4. Slides (.pptx, 2 slides): slide 1 name + wan + bracket/fullwidth; slide 2 body + comment
  const slidesBytes = buildSlidesWithComment({
    slide1Title: `Quarterly Deck ${seed}`,
    nameText: `${enName2} / ${zhName1}`,
    wanText: wanWritten,
    bracketText: bracketA?.written ?? "（华东保税区）",
    slide2Title: "Operations Review",
    slide2Body: `Pier schedule ${slideBodyToken} completed at ${pctWritten}.`,
    slideComment: `Slide reviewer note ${slideCommentToken}.`,
  });

  // 5. Markdown (.md): mixed EN + ZH, continuous 2/3/4-char Chinese without spaces, plain number queried with commas, brackets/fullwidth, table cell
  const mdText = [
    `# Harbour Summary ${seed} · 港口汇总`,
    "",
    `Owner: ${enName3}（${zhName2}），批复总额${plainWritten}元。`,
    `重点核对${zh2b}与${zh3b}的${zh4b}，涉及${bracketB?.written ?? "【临港专项台账】"}，并附财务报表复核说明。`,
    "",
    `| Item | Value |`,
    `| --- | --- |`,
    `| ${mdTableToken} | ${commaFormatted} |`,
    "",
  ].join("\n");

  // 6. Transcript (.vtt): timed cues with speaker, name, Chinese term, leading-zero code
  const vttText = [
    "WEBVTT",
    "",
    "00:00:02.000 --> 00:00:06.000",
    `<v ${enName1}>Opening review for ${vttUniqueToken} with code ${codeVtt}.`,
    "",
    "00:00:07.000 --> 00:00:12.000",
    `<v ${zhName1}>${zh3a}已核实${wanWritten}拨款记录。`,
    "",
  ].join("\n");

  // 7. Note (Mind): mixed English & Chinese with planted unique facts
  const noteOriginalFact = noteUniqueToken;
  const noteTitle = `Field Note ${seed}`;
  const noteBlocks: JSONContent[] = [
    note(`Draft summary ${noteOriginalFact} prepared by ${zhName2}.`),
    note(`Reference code ${codeNote} covers ${zh4a} at ${pctWritten}.`),
  ];

  // Decoy Documents with overlapping everyday words so ranking is exercised honestly
  const decoys = [
    {
      fileName: `Harbour Log Alpha ${seed}.md`,
      contents: `# Harbour Log Alpha\n\nRoutine harbour review and quarterly schedule update for 2026.\n`,
    },
    {
      fileName: `Harbour Log Beta ${seed}.md`,
      contents: `# Harbour Log Beta\n\n港口日常巡检与季度台账归档说明。\n`,
    },
    {
      fileName: `Office Memo ${seed}.md`,
      contents: `# Office Memo\n\nStandard clerk filing notes for north and south berths.\n`,
    },
    {
      fileName: `季度备忘 ${seed}.md`,
      contents: `# 季度备忘\n\n财务部常规复核记录，无新增专项变更。\n`,
    },
  ];

  const facts: PlantedFact[] = [
    {
      id: "word-name",
      category: "name",
      written: enName1,
      queries: [enName1],
      target: "word",
      place: { kind: "any" },
      claimSentence: `Contract clause was reviewed by ${enName1}.`,
    },
    {
      id: "word-code",
      category: "leading-zero",
      written: codeWord,
      queries: [codeWord],
      target: "word",
      place: { kind: "any" },
      claimSentence: `Reference code ${codeWord} applies to the agreement.`,
    },
    {
      id: "word-commas",
      category: "number-commas",
      written: commaFormatted,
      queries: [commaFormatted, commaPlain],
      target: "word",
      place: { kind: "any" },
      claimSentence: `Agreement total was ${commaFormatted}.`,
    },
    {
      id: "word-table",
      category: "table-cell",
      written: wordTableToken,
      queries: [wordTableToken],
      target: "word",
      place: { kind: "any" },
      claimSentence: `Berth table lists ${wordTableToken}.`,
    },
    {
      id: "word-comment",
      category: "comment",
      written: wordCommentToken,
      queries: [wordCommentToken],
      target: "word",
      place: { kind: "any" },
      claimSentence: `Audit remark ${wordCommentToken} was confirmed.`,
    },
    {
      id: "word-footnote",
      category: "footnote",
      written: wordFootnoteToken,
      queries: [wordFootnoteToken],
      target: "word",
      place: { kind: "any" },
      claimSentence: `Footnote detail ${wordFootnoteToken} explains clause 4.`,
    },
    {
      id: "pdf-hyphen",
      category: "pdf-hyphen-split",
      written: `${hypLeft}-\n${hypRight}`,
      queries: [hypWhole],
      target: "pdf",
      place: { kind: "page", page: 1 },
      claimSentence: `The ${hypWhole} signed off on ${dateIso}.`,
    },
    {
      id: "pdf-hyphen-compound",
      category: "pdf-hyphen-split",
      written: "self-\nreported",
      queries: ["self-reported", "selfreported"],
      target: "pdf",
      place: { kind: "page", page: 1 },
    },
    {
      id: "pdf-comment",
      category: "comment",
      written: pdfFreeTextToken,
      queries: [pdfFreeTextToken],
      target: "pdf",
      place: { kind: "page", page: 1 },
    },
    {
      id: "pdf-date",
      category: "date",
      written: dateIso,
      queries: [dateIso],
      target: "pdf",
      place: { kind: "page", page: 1 },
    },
    {
      id: "pdf-date-zh",
      category: "date",
      written: dateZh,
      queries: [dateZh],
      target: "pdf",
      place: { kind: "page", page: 2 },
    },
    {
      id: "pdf-table",
      category: "table-cell",
      written: pdfTableToken,
      queries: [pdfTableToken],
      target: "pdf",
      place: { kind: "page", page: 2 },
      claimSentence: `Sector ${pdfTableToken} handled 940 tons.`,
    },
    {
      id: "pdf-zh3",
      category: "zh-3",
      written: zh3a,
      queries: [zh3a],
      target: "pdf",
      place: { kind: "page", page: 2 },
    },
    {
      id: "pdf-zh4",
      category: "zh-4",
      written: zh4a,
      queries: [zh4a],
      target: "pdf",
      place: { kind: "page", page: 2 },
    },
    {
      id: "book-code",
      category: "leading-zero",
      written: codeBook,
      queries: [codeBook],
      target: "workbook",
      place: { kind: "sheet", sheet: summarySheet, row: 2 },
      claimSentence: `Summary sheet code is ${codeBook}.`,
    },
    {
      id: "book-percent",
      category: "number-percent",
      written: pctWritten,
      queries: [pctWritten],
      target: "workbook",
      place: { kind: "sheet", sheet: summarySheet, row: 2 },
    },
    {
      id: "book-table",
      category: "table-cell",
      written: bookTableToken,
      queries: [bookTableToken],
      target: "workbook",
      place: { kind: "sheet", sheet: summarySheet, row: 3 },
      claimSentence: `Summary sheet includes ${bookTableToken}.`,
    },
    {
      id: "book-comment",
      category: "comment",
      written: bookCommentToken,
      queries: [bookCommentToken],
      target: "workbook",
      place: { kind: "sheet", sheet: summarySheet },
    },
    {
      id: "book-worked-sum",
      category: "number-commas",
      written: workedSumFormatted,
      queries: [workedSumFormatted, String(workedSumRaw)],
      target: "workbook",
      place: { kind: "sheet", sheet: summarySheet, row: 4 },
      claimSentence: `Computed grand total equalled ${workedSumFormatted}.`,
    },
    {
      id: "book-zh2",
      category: "zh-2",
      written: zh2a,
      queries: [zh2a],
      target: "workbook",
      place: { kind: "sheet", sheet: zhSheet, row: 2 },
    },
    {
      id: "book-wan",
      category: "number-wan",
      written: wanWritten,
      queries: [wanWritten],
      target: "workbook",
      place: { kind: "sheet", sheet: zhSheet, row: 2 },
    },
    {
      id: "slides-name",
      category: "name",
      written: enName2,
      queries: [enName2],
      target: "slides",
      place: { kind: "page", page: 1 },
    },
    {
      id: "slides-zh-name",
      category: "name",
      written: zhName1,
      queries: [zhName1],
      target: "slides",
      place: { kind: "page", page: 1 },
    },
    {
      id: "slides-bracket",
      category: "brackets-fullwidth",
      written: bracketA?.written ?? "（华东保税区）",
      queries: [...(bracketA?.queries ?? ["华东保税区"])],
      target: "slides",
      place: { kind: "page", page: 1 },
    },
    {
      id: "slides-body",
      category: "table-cell",
      written: slideBodyToken,
      queries: [slideBodyToken],
      target: "slides",
      place: { kind: "page", page: 2 },
      claimSentence: `Pier schedule ${slideBodyToken} completed at ${pctWritten}.`,
    },
    {
      id: "slides-comment",
      category: "comment",
      written: slideCommentToken,
      queries: [slideCommentToken],
      target: "slides",
      place: { kind: "page", page: 2 },
    },
    {
      id: "md-name",
      category: "name",
      written: enName3,
      queries: [enName3],
      target: "markdown",
      place: { kind: "any" },
    },
    {
      id: "md-zh2",
      category: "zh-2",
      written: zh2b,
      queries: [zh2b],
      target: "markdown",
      place: { kind: "any" },
    },
    {
      id: "md-zh3",
      category: "zh-3",
      written: zh3b,
      queries: [zh3b],
      target: "markdown",
      place: { kind: "any" },
    },
    {
      id: "md-zh4",
      category: "zh-4",
      written: zh4b,
      queries: [zh4b],
      target: "markdown",
      place: { kind: "any" },
    },
    {
      id: "md-bracket",
      category: "brackets-fullwidth",
      written: bracketB?.written ?? "【临港专项台账】",
      queries: [...(bracketB?.queries ?? ["临港专项台账"])],
      target: "markdown",
      place: { kind: "any" },
    },
    {
      id: "md-plain-number",
      category: "number-commas",
      written: plainWritten,
      queries: [plainWritten, plainCommas],
      target: "markdown",
      place: { kind: "any" },
    },
    {
      id: "md-trad-to-simp",
      category: "zh-4",
      written: "财务报表",
      queries: ["財務報表"],
      target: "markdown",
      place: { kind: "any" },
    },
    {
      id: "md-table",
      category: "table-cell",
      written: mdTableToken,
      queries: [mdTableToken],
      target: "markdown",
      place: { kind: "any" },
      claimSentence: `Summary table records ${mdTableToken}.`,
    },
    {
      id: "vtt-unique",
      category: "name",
      written: vttUniqueToken,
      queries: [vttUniqueToken],
      target: "transcript",
      place: { kind: "any" },
      claimSentence: `Transcript opens review for ${vttUniqueToken}.`,
    },
    {
      id: "vtt-code",
      category: "leading-zero",
      written: codeVtt,
      queries: [codeVtt],
      target: "transcript",
      place: { kind: "any" },
    },
    {
      id: "note-unique",
      category: "name",
      written: noteOriginalFact,
      queries: [noteOriginalFact],
      target: "note",
      place: { kind: "any" },
      isNote: true,
    },
    {
      id: "note-code",
      category: "leading-zero",
      written: codeNote,
      queries: [codeNote],
      target: "note",
      place: { kind: "any" },
      isNote: true,
    },
  ];

  // Lifecycle replacement Word file (swaps wordTableToken -> updatedWordFact)
  const updatedWordFact = `UpdatedClause${seed}Z`;
  const updatedWordBody = wordFile({
    body: [
      paragraph(`Harbour Agreement ${seed} Revised`),
      paragraph(`Revised berth entry ${updatedWordFact} replaces earlier figure.`),
    ].join(""),
  });

  const wallSecret = `WalledVaultSecret${seed}Q`;
  const restartFacts = [
    {
      fileName: `RestartA-${seed}.md`,
      fact: `RestartAlpha${seed}R`,
      contents: `# Restart Alpha\n\nMid-read recovery token RestartAlpha${seed}R verified.\n`,
    },
    {
      fileName: `RestartB-${seed}.md`,
      fact: `重启核验词${seed}`,
      contents: `# 重启文档\n\n系统重启后应保留重启核验词${seed}全部内容。\n`,
    },
  ];

  return {
    seed,
    files: [
      { target: "word", fileName: `Agreement-${seed}.docx`, bytes: wordBytes },
      { target: "pdf", fileName: `Inspection-${seed}.pdf`, bytes: pdfBytes },
      { target: "workbook", fileName: `Ledger-${seed}.xlsx`, bytes: workbookBytes },
      { target: "slides", fileName: `Briefing-${seed}.pptx`, bytes: slidesBytes },
      { target: "markdown", fileName: `Summary-${seed}.md`, bytes: mdText },
      { target: "transcript", fileName: `Call-${seed}.vtt`, bytes: vttText },
    ],
    decoys,
    noteTitle,
    noteBlocks,
    facts,
    absentQueries: [`NoSuchToken${seed}Xyz`, "玄冥虚构专词", `00999${seed}88`],
    lifecycle: {
      updatedWordFact,
      updatedWordBody,
      renamedDocNewName: `RenamedBriefing${seed}`,
      noteEditedFact: `EditedNoteToken${seed}E`,
      noteOriginalFact,
      wallSecret,
      wallDocName: `Confidential-${seed}.md`,
      wallDocContents: `# Confidential Brief\n\nKept inside wall secret ${wallSecret} for client only.\n`,
      restartFacts,
    },
  };
}
