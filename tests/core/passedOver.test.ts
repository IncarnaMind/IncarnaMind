/**
 * What a check says of the places in a deck, a workbook and a PDF that its lines don't hold (#5099):
 * words that may state a fact are asked about, or the card names where they stand.
 */
import { beforeAll, describe, expect, test, vi } from "vitest";

vi.mock("../../src/renderer/src/core", () => ({
  core: { on: () => () => undefined, annotationCounts: async () => ({}) },
  files: {},
}));

import { join } from "node:path";
import { type Core, DATABASE_FILE } from "../../src/core";
import { leftUnreadOf } from "../../src/core/answers/checks/leftUnread";
import { MIND_SETTINGS_FIELD } from "../../src/core/api";
import { mathText } from "../../src/core/documents/formats/mathText";
import { parseXml } from "../../src/core/documents/formats/xml";
import type { Language } from "../../src/core/language";
import { openDatabase } from "../../src/core/storage";
import { evaluateFileCheck } from "../../src/renderer/src/fileCheck";
import { itemCheckButtonView } from "../../src/renderer/src/viewer/fileCheckProblem";
import { unreadFrom } from "../../src/shared/fileUnread";
import { type MessageKey, type MessageParams, translate } from "../../src/shared/i18n";
import { unreadPictureParts, unreadPlacesParts } from "../../src/shared/unreadWords";
import { verificationOf, writeVerification } from "../../src/shared/verification";
import { buildAgentShim } from "../helpers/agents";
import { checkedFilesCore } from "../helpers/checkedFiles";
import { createTempDataFolder, startCore } from "../helpers/core";
import {
  addAndProcess,
  createSourceFolder,
  waitForProcessing,
  writeSourceFile,
} from "../helpers/documents";
import { reopenedOn } from "../helpers/earlierChecks";
import { xlsxOf, xlsxPackage } from "../helpers/office";
import {
  bookOf,
  cellOf,
  chartFrame,
  chartOf,
  shape,
  picture as sheetPicture,
} from "../helpers/overSheets";
import { buildPdf } from "../helpers/pdf";
import { gradientPng } from "../helpers/png";
import { para, pptxOf, rel, sp, txBody, xfrm } from "../helpers/pptx";
import { wordFile, paragraph as wordParagraph } from "../helpers/word";
import { buildZip } from "../helpers/zip";

beforeAll(async () => {
  await buildAgentShim();
}, 60_000);

const XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`;
const A = `xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"`;
const R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const DIAGRAM = "http://schemas.openxmlformats.org/drawingml/2006/diagram";
const DGM = `xmlns:dgm="${DIAGRAM}"`;

const duesOf = (language: Language, amount: number) =>
  language === "en"
    ? `Harbour dues rose to ${amount} pounds in May.`
    : `港口收费在五月升到${amount}英镑。`;

/** A file's card and its button, as the window shows them. */
async function shownBy(core: Core, documentId: string, folderId: string, language: Language) {
  const t = (...[key, params]: [MessageKey, MessageParams?]) => translate(language, key, params);
  const doc = await core.readCheckDoc({ kind: "file", documentId });
  if (!doc) throw new Error("No check.");
  const { evaluation, verification } = evaluateFileCheck(doc, {
    documents: await core.listDocuments(),
    keptCitationTexts: [],
    folderId,
  });
  const { state, wholeCheck, health } = evaluation;
  const places = health.unreadPlaces ?? [];
  const button = itemCheckButtonView(
    {
      state,
      wholeCheck,
      ranToEnd: true,
      hasCheckDoc: true,
      referenceCount: 0,
      unreadPlaces: places,
      running: null,
      asked: null,
      outcome: undefined,
      appRunning: false,
    },
    t,
    language,
  );
  return {
    card: [
      ...unreadPlacesParts(health, t, language),
      ...unreadPictureParts(verification?.unread?.pictures.length ?? 0, t, language),
    ].join(" · "),
    button: button.tone,
    places,
  };
}

/** Checks a file as the app does; only the dues of 9 pounds are the sources' claim. */
async function checkOf(language: Language, name: string, bytes: Uint8Array) {
  const line = duesOf(language, 9);
  const started = await checkedFilesCore(`# Dues\n\n${line}\n`, (text) =>
    text.includes(line) ? "supported" : "own view",
  );
  const { core, files, coast, checked, asked } = started;
  await core.updateSettings({ user: { language } });
  const { document, check } = await checked(await writeSourceFile(files, name, bytes));
  return {
    ...started,
    document,
    check,
    /** The lines asked about so far, without a sheet's name or a title. */
    asked: () => asked.sentences.map((each) => each.trim()).filter((each) => /\d/u.test(each)),
    shown: () => shownBy(core, document.id, coast.id, language),
    /** What Copy corrections puts on the clipboard. */
    copied: async () => (await core.fileCorrections(check.targetId)).text,
  };
}

const frame = (id: number, uri: string, inner: string) =>
  `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="F${id}"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="457200" y="914400"/><a:ext cx="6000000" cy="3000000"/></p:xfrm><a:graphic><a:graphicData uri="${uri}">${inner}</a:graphicData></a:graphic></p:graphicFrame>`;
const box = (id: number, text: string, y = 900_000) =>
  sp({
    id,
    name: `Box ${id}`,
    spPr: xfrm(457_200, y, 6_000_000, 400_000),
    body: txBody(para(text)),
  });
const picture = (relId: string) =>
  `<p:pic><p:nvPicPr><p:cNvPr id="0" name=""/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${relId}"/></p:blipFill><p:spPr>${xfrm(457_200, 900_000, 7_000_000, 3_500_000)}</p:spPr></p:pic>`;
const MC = `xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"`;
const M = `xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"`;

/** A text box as PowerPoint saves one that holds an equation: itself, and a picture for a reader without them. */
const equationBox = (before: string, after: string) =>
  `<mc:AlternateContent ${MC}><mc:Choice xmlns:a14="http://schemas.microsoft.com/office/drawing/2010/main" Requires="a14">${sp({ id: 11, name: "Equation", spPr: xfrm(1, 900_000, 5_000_000, 300_000), body: txBody(`<a:p><a:r><a:t>${before}</a:t></a:r><a14:m><m:oMath ${M}><m:sSup><m:e><m:r><m:t>2</m:t></m:r></m:e><m:sup><m:r><m:t>22</m:t></m:r></m:sup></m:sSup></m:oMath></a14:m><a:r><a:t>${after}</a:t></a:r></a:p>`) })}</mc:Choice><mc:Fallback>${sp({ id: 11, name: "Equation", spPr: xfrm(1, 900_000, 5_000_000, 300_000), body: txBody(para(" ")) })}</mc:Fallback></mc:AlternateContent>`;

const modern = (kind: string, id: string, target: string) =>
  `<Relationship Id="${id}" Type="http://schemas.microsoft.com/office/${kind}" Target="${target}"/>`;

function deckOf(language: Language): Uint8Array {
  const dues = (amount: number) => duesOf(language, amount);
  const drawnText = (text: string) =>
    `<dsp:sp modelId="{1}"><dsp:nvSpPr><dsp:cNvPr id="0" name=""/><dsp:cNvSpPr/></dsp:nvSpPr><dsp:spPr>${xfrm(0, 0, 1_000_000, 500_000)}</dsp:spPr><dsp:txBody><a:bodyPr/><a:p><a:r><a:t>${text}</a:t></a:r></a:p></dsp:txBody></dsp:sp>`;
  const data = (text: string) =>
    `${XML}<dgm:dataModel ${DGM} ${A}><dgm:ptLst><dgm:pt modelId="1"><dgm:t><a:bodyPr/><a:p><a:r><a:t>${text}</a:t></a:r></a:p></dgm:t></dgm:pt></dgm:ptLst></dgm:dataModel>`;
  const diagram = `<dgm:relIds ${DGM} r:dm="rData"/>`;
  return pptxOf({
    layout: { shapes: box(50, dues(61)) },
    master: { shapes: box(51, dues(62)) },
    slides: [
      {
        shapes: box(3, dues(9)),
        rels:
          rel("rNotes", "notesSlide", "../notesSlides/notesSlide1.xml") +
          rel("rComments", "comments", "../comments/comment1.xml"),
      },
      {
        shapes: equationBox(
          language === "en" ? "The log holds " : "日志保存了 ",
          language === "en" ? " readings." : " 条读数。",
        ),
      },
      {
        shapes: frame(6, DIAGRAM, diagram),
        rels:
          rel("rData", "diagramData", "../diagrams/data1.xml") +
          modern("2007/relationships/diagramDrawing", "rDrawn", "../diagrams/drawing1.xml"),
      },
      {
        shapes: frame(7, DIAGRAM, diagram),
        rels: rel("rData", "diagramData", "../diagrams/data2.xml"),
      },
      {
        shapes: `<mc:AlternateContent ${MC}><mc:Choice xmlns:cx1="http://schemas.microsoft.com/office/drawing/2015/9/8/chartex" Requires="cx1">${frame(12, "http://schemas.microsoft.com/office/drawing/2014/chartex", `<cx:chart xmlns:cx="http://schemas.microsoft.com/office/drawing/2014/chartex" r:id="rChart"/>`)}</mc:Choice><mc:Fallback>${picture("rPicture")}</mc:Fallback></mc:AlternateContent>`,
        rels: rel("rPicture", "image", "../media/image1.png"),
      },
      {
        shapes: frame(
          14,
          "http://schemas.openxmlformats.org/presentationml/2006/ole",
          `<p:oleObj name="Worksheet" progId="Excel.Sheet.12"><p:embed/>${picture("rPicture")}</p:oleObj>`,
        ),
        rels: rel("rPicture", "image", "../media/image2.png"),
      },
    ],
    parts: [
      { name: "ppt/diagrams/data1.xml", data: data(dues(63)) },
      {
        name: "ppt/diagrams/drawing1.xml",
        data: `${XML}<dsp:drawing xmlns:dsp="http://schemas.microsoft.com/office/drawing/2008/diagram" ${A}><dsp:spTree><dsp:nvGrpSpPr/><dsp:grpSpPr/>${drawnText(dues(31))}</dsp:spTree></dsp:drawing>`,
      },
      { name: "ppt/diagrams/data2.xml", data: data(dues(32)) },
      ...[1, 2].map((n) => ({
        name: `ppt/media/image${n}.png`,
        data: Buffer.from(gradientPng(64, n)),
      })),
      {
        name: "ppt/comments/comment1.xml",
        data: `${XML}<p:cmLst xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cm authorId="0"><p:pos x="1" y="1"/><p:text>${dues(64)}</p:text></p:cm></p:cmLst>`,
      },
      {
        name: "ppt/notesSlides/notesSlide1.xml",
        data: `${XML}<p:notes ${A} xmlns:r="${R}" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree>${sp({ ph: `<p:ph type="body" idx="1"/>`, body: txBody(para(dues(33))) })}${box(3, dues(65))}${sp({ id: 4, name: "Number", body: txBody(`<a:p><a:fld id="{1}" type="slidenum"><a:t>1</a:t></a:fld></a:p>`) })}</p:spTree></p:cSld></p:notes>`,
      },
    ],
  });
}

const WORDS = {
  en: {
    equation: "The log holds 2^22 readings.",
    deck: "Not read: 1 text box and 1 chart · 1 picture not looked at",
    book: "Not read: 2 text boxes, 1 chart, and 1 cell note · 1 picture not looked at",
    note: "Not read: 1 cell note",
    hidden: "Not read: 1 hidden sheet",
    pdf: "Not read: 2 text boxes",
  },
  "zh-CN": {
    equation: "日志保存了 2^22 条读数。",
    deck: "未读取：1 个文本框和 1 个图表 · 1 张图片未查看",
    book: "未读取：2 个文本框、1 个图表和 1 条单元格备注 · 1 张图片未查看",
    note: "未读取：1 条单元格备注",
    hidden: "未读取：1 个隐藏工作表",
    pdf: "未读取：2 个文本框",
  },
};

const run = (text: string) => `<m:r><m:t>${text}</m:t></m:r>`;
const power = (of: string, to: string) =>
  `<m:sSup><m:e>${of}</m:e><m:sup>${run(to)}</m:sup></m:sSup>`;

describe.each(["en", "zh-CN"] as const)("places that hold words, %s", (language) => {
  const words = WORDS[language];
  const dues = (amount: number) => duesOf(language, amount);

  test("a deck's equation box and SmartArt are asked about, and what can't be read is named", async () => {
    const { asked, shown, copied } = await checkOf(language, "Deck.pptx", deckOf(language));
    expect(asked().sort()).toEqual([dues(9), dues(33), words.equation, dues(31), dues(32)].sort());
    const { card, button, places } = await shown();
    expect({ card, button }).toEqual({ card: words.deck, button: "neutral" });
    expect(await copied()).toContain(words.deck);
    expect(places.map(({ kind, page }) => ({ kind, page }))).toEqual([
      { kind: "textBox", page: 1 },
      { kind: "chart", page: 5 },
    ]);
  });

  test("what stands over a sheet's cells is named, without what only repeats them", async () => {
    const group = `<xdr:grpSp><xdr:nvGrpSpPr><xdr:cNvPr id="5" name="G"/><xdr:cNvGrpSpPr/></xdr:nvGrpSpPr><xdr:grpSpPr/>${shape(dues(72))}</xdr:grpSp>`;
    const { asked, shown } = await checkOf(
      language,
      "Book.xlsx",
      bookOf({
        line: dues(9),
        over: [
          shape(dues(71)),
          group,
          shape(dues(9), "Dues!$A$2"),
          shape(" "),
          chartFrame("rChart1"),
          chartFrame("rChart2"),
          sheetPicture,
        ],
        notes: [
          ["Kim", `Kim:\n${dues(73)}`],
          ["tc={1}", dues(74)],
          ["Lee", "Lee:"],
        ],
        charts: [chartOf(dues(75)), chartOf(null)],
      }),
    );
    expect(asked()).toEqual([dues(9)]);
    const { card, button } = await shown();
    expect({ card, button }).toEqual({ card: words.book, button: "neutral" });
  });

  test("a note on a cell is named and leaves the button as it is", async () => {
    const { shown } = await checkOf(
      language,
      "Book.xlsx",
      bookOf({ line: dues(9), notes: [["Kim", dues(73)]] }),
    );
    const { card, button } = await shown();
    expect({ card, button }).toEqual({ card: words.note, button: "success" });
  });

  test("a hidden sheet is named until it is read too", async () => {
    const { core, document, shown, press, asked } = await checkOf(
      language,
      "Book.xlsx",
      xlsxOf([
        {
          name: "Dues",
          rows: [
            ["Berth", "2026"],
            ["West", 9],
          ],
        },
        {
          name: "Old",
          state: "hidden",
          rows: [
            ["Berth", "2025"],
            ["East", 81],
          ],
        },
      ]),
    );
    const { card, button } = await shown();
    expect({ card, button }).toEqual({ card: words.hidden, button: "neutral" });

    await core.readHiddenSheets(document.id);
    await expect
      .poll(async () => (await core.listDocuments()).find(({ id }) => id === document.id)?.status)
      .toBe("ready");
    await press({ kind: "file", documentId: document.id });
    expect(asked()).toContain("81");
    expect((await shown()).card).toBe("");
  });

  test("text typed onto a PDF's page is named, a sticky note isn't", async () => {
    const hex = (text: string) => `<${Buffer.from(text, "utf16le").swap16().toString("hex")}>`;
    const drawn = (text: string) =>
      language === "en"
        ? `BT /F1 11 Tf 2 6 Td (${text}) Tj ET`
        : `BT /F2 11 Tf 2 6 Td ${hex(text)} Tj ET`;
    const { asked, shown } = await checkOf(
      language,
      "Report.pdf",
      buildPdf([
        {
          ...(language === "en" ? { lines: [dues(9)] } : { chineseLines: [dues(9)] }),
          marks: [
            { subtype: "FreeText", rect: [72, 400, 372, 424], appearance: drawn(dues(91)) },
            { subtype: "Stamp", rect: [72, 300, 372, 324], appearance: drawn(dues(92)) },
            { subtype: "Stamp", rect: [72, 200, 372, 224], contents: "Kim", appearance: "" },
            { subtype: "Text", rect: [300, 600, 320, 620], contents: "Ask Kim." },
          ],
        },
      ]),
    );
    expect(asked()).toHaveLength(1);
    const { card, button } = await shown();
    expect({ card, button }).toEqual({ card: words.pdf, button: "neutral" });
  });
});

test("a value typed with an equals sign is asked about like a typed one, a formula isn't", async () => {
  const formula = (ref: string, text: string, saved: string, type = "") =>
    `<c r="${ref}"${type}><f>${text}</f><v>${saved}</v></c>`;
  const { asked } = await checkOf(
    "zh-CN",
    "账目.xlsx",
    xlsxPackage({
      sheets: [
        {
          name: "收费",
          xml: `<sheetData>
<row r="1">${cellOf("A1", "项目")}${cellOf("B1", "2026")}</row>
<row r="2">${cellOf("A2", "停泊费")}${formula("B2", "7001", "7001")}</row>
<row r="3">${cellOf("A3", "引航费")}${formula("B3", "7000+2", "7002")}</row>
<row r="4">${cellOf("A4", "合计")}${formula("B4", "SUM(B2:B3)", "14003")}</row>
<row r="5">${cellOf("A5", "折算")}${formula("B5", "B2*2", "14002")}</row>
<row r="6">${formula("A6", "&quot;港口收费在五月升到7003英镑。&quot;", "港口收费在五月升到7003英镑。", ` t="str"`)}</row>
</sheetData>`,
        },
      ],
    }),
  );
  const said = asked().join("\n").replaceAll(",", "");
  for (const typed of ["7001", "7002", "7003"]) expect(said).toContain(typed);
  for (const worked of ["14003", "14002"]) expect(said).not.toContain(worked);
});

test("rows past the limit and a damaged sheet are named, in a workbook and a CSV file", async () => {
  const line = duesOf("en", 9);
  const rows = [["Fact"], [line], ...Array.from({ length: 20_010 }, () => ["-"])];
  const cut = await checkOf("en", "Long.xlsx", xlsxOf([{ name: "Dues", rows }]));
  expect(await cut.shown()).toMatchObject({
    card: "Not read: rows after 20,000",
    button: "neutral",
    places: [{ kind: "rows", page: 1 }],
  });
  const csv = await checkOf(
    "zh-CN",
    "长表.csv",
    Buffer.from(
      rows
        .map(([each]) => each)
        .join("\n")
        .replace(line, duesOf("zh-CN", 9)),
    ),
  );
  expect((await csv.shown()).card).toBe("未读取：第 20,000 行之后的内容");
});

test("one damaged drawing on a sheet is named, beside what the rest of it holds", async () => {
  const equation = `<xdr:sp><xdr:nvSpPr><xdr:cNvPr id="4" name="Equation"/><xdr:cNvSpPr txBox="1"/></xdr:nvSpPr><xdr:spPr/><xdr:txBody><a:bodyPr/><a:p><m:oMath ${M}><m:r><m:t>9+1</m:t></m:r></m:oMath></a:p></xdr:txBody></xdr:sp>`;
  const { shown } = await checkOf(
    "zh-CN",
    "账目.xlsx",
    bookOf({
      line: duesOf("zh-CN", 9),
      over: [chartFrame("rChart1"), equation, chartFrame("rChart2")],
      notes: [["Kim", duesOf("zh-CN", 73)]],
      charts: ["<c:chartSpace><c:chart>", chartOf(duesOf("zh-CN", 75))],
    }),
  );
  const { card, places } = await shown();
  expect(places.map(({ kind }) => kind).sort()).toEqual([
    "cellNote",
    "chart",
    "damagedSheet",
    "textBox",
  ]);
  expect(card).toContain("1 个损坏工作表的部分内容");
});

test("a chart whose only typed words are in a box drawn over it is named once", async () => {
  const typedOver = `${XML}<c:userShapes xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" ${A} xmlns:cdr="http://schemas.openxmlformats.org/drawingml/2006/chartDrawing"><cdr:relSizeAnchor><cdr:sp><cdr:nvSpPr><cdr:cNvPr id="2" name="Box"/><cdr:cNvSpPr txBox="1"/></cdr:nvSpPr><cdr:spPr/><cdr:txBody><a:bodyPr/><a:p><a:r><a:t>${duesOf("en", 76)}</a:t></a:r></a:p></cdr:txBody></cdr:sp></cdr:relSizeAnchor></c:userShapes>`;
  const { shown } = await checkOf(
    "en",
    "Book.xlsx",
    bookOf({
      line: duesOf("en", 9),
      over: [chartFrame("rChart1")],
      charts: [chartOf(null)],
      parts: [
        {
          name: "xl/charts/_rels/chart1.xml.rels",
          data: `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rel("rShapes", "chartUserShapes", "../drawings/drawing2.xml")}</Relationships>`,
        },
        { name: "xl/drawings/drawing2.xml", data: typedOver },
      ],
    }),
  );
  expect((await shown()).card).toBe("Not read: 1 chart");
});

// protects=a deck an older version found no text in, because its words are all in SmartArt, is read again (#5099); fails_when=only decks with text are queued at the update.
test("a deck with words only in SmartArt is read again after the update", async () => {
  const data = `${XML}<dgm:dataModel ${DGM} ${A}><dgm:ptLst><dgm:pt modelId="1"><dgm:t><a:bodyPr/><a:p><a:r><a:t>${duesOf("zh-CN", 32)}</a:t></a:r></a:p></dgm:t></dgm:pt></dgm:ptLst></dgm:dataModel>`;
  const dataDir = await createTempDataFolder();
  const first = startCore(dataDir);
  const file = await writeSourceFile(
    await createSourceFolder(),
    "港口.pptx",
    pptxOf({
      slides: [
        {
          shapes: frame(7, DIAGRAM, `<dgm:relIds ${DGM} r:dm="rData"/>`),
          rels: rel("rData", "diagramData", "../diagrams/data1.xml"),
        },
      ],
      parts: [{ name: "ppt/diagrams/data1.xml", data }],
    }),
  );
  const [deck] = await addAndProcess(first, [file]);
  if (!deck) throw new Error("No deck.");
  await first.close();
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  db.run("UPDATE documents SET status = 'no-text', processing_version = 42");
  db.run("DELETE FROM passages");
  db.close();
  const second = startCore(dataDir);
  const [again] = await waitForProcessing(second, [deck.id]);
  expect(again?.status).toBe("ready");
  expect(await second.searchPassages("港口收费", { mode: "keyword" })).toHaveLength(1);
});

test.each([
  [
    "a power of a fraction",
    power(`<m:f><m:num>${run("1")}</m:num><m:den>${run("2")}</m:den></m:f>`, "2"),
    "(1/2)^2",
  ],
  ["a power of a power", power(power(run("2"), "3"), "2"), "(2^3)^2"],
  ["a power of a root", power(`<m:rad><m:deg/><m:e>${run("5")}</m:e></m:rad>`, "2"), "(√5)^2"],
  ["a unit's power", power(run("km"), "2"), "km^2"],
  ["a negative number's", power(run("-2"), "2"), "-2^2"],
  [
    "powers forty deep",
    Array.from({ length: 40 }).reduce<string>((inner) => power(inner, "2"), run("3")),
    `${"(".repeat(39)}3^2${")^2".repeat(39)}`,
  ],
])("an equation says what it raises: %s", (_, omml, said) => {
  expect(mathText(parseXml(`<m:oMath ${M}>${omml}</m:oMath>`))).toBe(said);
});

test.each(["pdf", "xlsx"] as const)(
  "a %s that can't be opened again isn't taken as whole",
  async (kind) => {
    const closed = { readDrawnPages: async () => null, readSheetsLeftOut: async () => null };
    const unread = await leftUnreadOf(closed, { id: "d", kind, unreadParts: null }, { units: [] });
    expect(unreadFrom(unread)).toEqual({ pages: [], pictures: [], places: [], lookAgain: true });
  },
);

// protects=a check made before the update names what it left out once it is run again, though no line of it changed; fails_when=the record keeps no places after the press; no_claim=decks, which are read again whole.
test.each([
  ["was made before", undefined],
  ["couldn't open the file", { pages: [], pictures: [], places: [], lookAgain: true as const }],
])("a check that %s names its places when it is run again", async (_, unread) => {
  const line = duesOf("zh-CN", 9);
  const { core, dataDir, coast, check, document } = await checkOf(
    "zh-CN",
    "账目.xlsx",
    bookOf({ line, over: [shape(duesOf("zh-CN", 71))] }),
  );
  const made = verificationOf(check.doc);
  if (!made) throw new Error("No record.");
  writeVerification(check.doc.getMap(MIND_SETTINGS_FIELD), { ...made, unread });
  await core.close();
  const updated = await reopenedOn(dataDir, check, () => "supported");
  const shown = () => shownBy(updated.core, document.id, coast.id, "zh-CN");
  expect((await shown()).card).toBe("");
  await updated.press({ kind: "file", documentId: document.id });
  expect((await shown()).card).toBe("未读取：1 个文本框");
  expect(updated.asked.sentences).toEqual([]);
});

test.each([
  {
    language: "en" as const,
    wordCard: "Not read: page headers",
    deckCard: "Not read: slide footers",
    chartCard: "Not read: 1 chart sheet",
    formulaCard: "Not read: 1 formula result that couldn’t be worked out",
  },
  {
    language: "zh-CN" as const,
    wordCard: "未读取：页眉",
    deckCard: "未读取：幻灯片页脚",
    chartCard: "未读取：1 个图表工作表",
    formulaCard: "未读取：1 个无法算出的公式结果",
  },
])(
  "What Check didn't read names Word headers, slide footers, unread chart sheets and unworked formulas ($language)",
  async ({ language, wordCard, deckCard, chartCard, formulaCard }) => {
    const line = duesOf(language, 9);
    const word = await checkOf(
      language,
      "Report.docx",
      wordFile({
        body: `${wordParagraph(line)}<w:sectPr><w:headerReference w:type="default" r:id="rIdH1"/></w:sectPr>`,
        headers: { rIdH1: wordParagraph("NORTHERN PORT — LIABILITY CAP 50000") },
      }),
    );
    expect((await word.shown()).card).toBe(wordCard);
    await word.core.close();

    const deck = await checkOf(
      language,
      "Deck.pptx",
      pptxOf({
        slides: [
          {
            shapes: [
              box(2, line),
              sp({
                id: 3,
                name: "Footer",
                ph: '<p:ph type="ftr"/>',
                body: txBody(para("NORTHERN PORT FOOTER")),
              }),
            ].join(""),
          },
        ],
      }),
    );
    expect((await deck.shown()).card).toBe(deckCard);
    await deck.core.close();

    const chartBook = await checkOf(
      language,
      "ChartTab.xlsx",
      buildZip([
        {
          name: "[Content_Types].xml",
          data: `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>`,
        },
        {
          name: "_rels/.rels",
          data: `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
        },
        {
          name: "xl/workbook.xml",
          data: `${XML}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Data" sheetId="1" r:id="rId1"/><sheet name="ChartTab" sheetId="2" r:id="rId2"/></sheets></workbook>`,
        },
        {
          name: "xl/_rels/workbook.xml.rels",
          data: `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chartsheet" Target="chartsheets/sheet1.xml"/></Relationships>`,
        },
        {
          name: "xl/worksheets/sheet1.xml",
          data: `${XML}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1">${cellOf("A1", "Fact")}</row><row r="2">${cellOf("A2", line)}</row></sheetData></worksheet>`,
        },
        {
          name: "xl/chartsheets/sheet1.xml",
          data: `${XML}<chartsheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"/>`,
        },
      ]),
    );
    expect((await chartBook.shown()).card).toBe(chartCard);
    await chartBook.core.close();

    const unworkedBook = await checkOf(
      language,
      "Unworked.xlsx",
      xlsxPackage({
        sheets: [
          {
            name: "Data",
            xml: `<sheetData><row r="1">${cellOf("A1", "Fact")}${cellOf("B1", "Calc")}</row><row r="2">${cellOf("A2", line)}<c r="B2"><f>UNKNOWN_FN_XYZ()</f></c></row></sheetData>`,
          },
        ],
      }),
    );
    expect((await unworkedBook.shown()).card).toBe(formulaCard);
    await unworkedBook.core.close();
  },
  90_000,
);
