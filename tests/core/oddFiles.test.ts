import { readdirSync } from "node:fs";
import { readFile, stat, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { describe, expect, test } from "vitest";
import { type Core, DATABASE_FILE, type UnreadReason } from "../../src/core";
import { decodeDefaultOrder, decodeDocumentText } from "../../src/core/documents/decode";
import { extractCsv } from "../../src/core/documents/formats/csv";
import { htmlMarkdown } from "../../src/core/documents/formats/html";
import { contentKindOf } from "../../src/core/documents/formats/sniff";
import { lineUnits, markdownUnits } from "../../src/core/documents/formats/text";
import { notReadLineOfDocument, notReadLineOfParts } from "../../src/core/documents/notRead";
import { PROCESSING_VERSION } from "../../src/core/documents/processing";
import { openDatabase } from "../../src/core/storage";
import { type MessageKey, type MessageParams, translate } from "../../src/shared/i18n";
import { quoteInUnits } from "../../src/shared/locations";
import { findQuote } from "../../src/shared/quoteMatch";
import { skippedStep } from "../../src/shared/skippedFiles";
import { unreadFileText } from "../../src/shared/unreadFiles";
import { createTempDataFolder, startCore } from "../helpers/core";
import {
  addAndProcess,
  createSourceFolder,
  linkAndProcess,
  sha256,
  waitForProcessing,
  writeSourceFile,
} from "../helpers/documents";
import { encode, utf16 } from "../helpers/encodings";
import {
  compoundFile,
  docxOf,
  encryptedOfficeFile,
  legacyOfficeFile,
  xlsxOf,
} from "../helpers/office";
import { buildPdf, type PdfOptions } from "../helpers/pdf";
import { pptxOf } from "../helpers/pptx";

const en = (key: MessageKey, params?: MessageParams) => translate("en", key, params);
const zh = (key: MessageKey, params?: MessageParams) => translate("zh-CN", key, params);

const CHINESE = "第一季度港口费用为一百二十万元。\n潮汐表已经更新，请各部门按时查阅。\n";
const FRENCH =
  "Le café de la gare ouvre à sept heures.\nRéunion prévue à l’hôtel de ville, côté rue.\n";
const RUSSIAN = "Отчёт о продажах за третий квартал.\nВстреча назначена на понедельник.\n";
const POLISH = "Spotkanie odbędzie się w poniedziałek rano.\nProszę przynieść dane.\n";
const HALF_KANA = "ｺﾝﾋﾟｭｰﾀ ｼｮﾘ ｹｯｶ ﾒｰﾙ ｻｰﾊﾞｰ ｾｯﾃｲ\n";

/** Binary bytes containing zero bytes: refused as binary data, not text. */
function binaryBytes(length: number): Uint8Array {
  let seed = 11;
  return new Uint8Array(length).map(() => {
    seed = (seed * 1103515245 + 12345) % 2 ** 31;
    return (seed >> 16) % 256;
  });
}

const PICTURE_ONLY = `<p:pic><p:nvPicPr><p:cNvPr id="2" name="Picture 1"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rIdPicture"/></p:blipFill><p:spPr/></p:pic>`;

const textPdf = (text: string, options: PdfOptions = {}) => buildPdf([{ lines: [text] }], options);

/**
 * What a User sees of a file: it reads, and its text is there; it reads in part, and one line
 * says what wasn't; or it isn't read, and one line says why and what to do. `tools`: the line an
 * agent's Tools give with the Document.
 */
type Outcome =
  | { read: string }
  | { partly: string; zh?: string; text?: string }
  | { refused: UnreadReason; line: string; zh?: string; tools?: string };

/** Each odd file of the no-model pass (#4032), built here, and what the User should see of it. */
const CASES: readonly { name: string; bytes: () => Uint8Array | string; outcome: Outcome }[] = [
  { name: "GBK notes.txt", bytes: () => encode("gb18030", CHINESE), outcome: { read: CHINESE } },
  {
    name: "Shift-JIS half-kana.txt",
    bytes: () => encode("shift_jis", HALF_KANA),
    outcome: {
      partly: "read as Shift-JIS — if the letters look wrong, save it as UTF-8",
      zh: "已按 Shift-JIS 读取，如果文字显示有误，请另存为 UTF-8 编码",
      text: "ｺﾝﾋﾟｭｰﾀ ｼｮﾘ",
    },
  },
  {
    name: "Russian memo.txt",
    bytes: () => encode("windows-1251", RUSSIAN),
    outcome: { read: RUSSIAN },
  },
  {
    name: "Polish memo.md",
    bytes: () => encode("windows-1250", POLISH),
    outcome: { read: POLISH },
  },
  {
    name: "Latin notes.txt",
    bytes: () => encode("windows-1252", FRENCH),
    outcome: { read: FRENCH },
  },
  {
    // As Czech in Windows-1250, "crčme" reads as words too: too few letters to tell them apart.
    // In a Linked folder, the line tells the User to save as UTF-8 without "add it again".
    name: "Prices.md",
    bytes: () => encode("windows-1252", "# Tarifs\n\nCafé crème : 3,50 €\nThé glacé : 4,20 €\n"),
    outcome: {
      partly: "read as Windows-1252 — if the letters look wrong, save it as UTF-8",
      zh: "已按 Windows-1252 读取，如果文字显示有误，请另存为 UTF-8 编码",
      text: "Café crème : 3,50 €",
    },
  },
  {
    // Latin-1 writes these letters in the same bytes as Windows-1252.
    name: "Latin-1 names.csv",
    bytes: () =>
      encode(
        "windows-1252",
        "Name,Ville,Note\nRené,Montréal,Réunion prévue à sept heures\nZoé,Côté,Entrée côté rue et hôtel de ville\n",
      ),
    outcome: { read: "René\tMontréal" },
  },
  {
    name: "UTF-16 export.txt",
    bytes: () => utf16(`Quarter\tDues\nQ1\t1,200\n${CHINESE}`, "le", false),
    outcome: { read: `Quarter\tDues\nQ1\t1,200\n${CHINESE}` },
  },
  {
    name: "One NUL.txt",
    bytes: () => "Spring tides happen\u0000 at new moon.\n",
    outcome: { read: "Spring tides happen at new moon." },
  },
  {
    name: "French ledger.csv",
    bytes: () =>
      encode(
        "windows-1252",
        "Article,Montant,Note\nCafé,1200,Réunion prévue à sept heures\nThé,3400,Entrée côté rue et hôtel de ville\n",
      ),
    outcome: { read: "Réunion prévue à sept heures" },
  },
  {
    name: "French page.html",
    bytes: () =>
      encode(
        "windows-1252",
        `<html><body><p>${FRENCH}L’entrée principale donne sur la place du marché, près du café.\n</p></body></html>`,
      ),
    outcome: { read: "Réunion prévue à l’hôtel de ville, côté rue." },
  },
  {
    // Detection alone would read this name as GB18030's 怀拍吕虾; the page says what it is.
    name: "Declared page.html",
    bytes: () => encode("euc-jp", '<html><head><meta charset="euc-jp"></head><p>山田太郎</p>'),
    outcome: { read: "山田太郎" },
  },
  {
    // Damaged GBK (cut mid-character before the trailing newline): reads as GB18030 with U+FFFD, flagged.
    name: "Damaged GBK.txt",
    bytes: () => {
      const full = encode("gb18030", CHINESE);
      return full.subarray(0, full.length - 2);
    },
    outcome: {
      partly: "some characters couldn’t be read: save it as UTF-8",
      zh: "有些字符未能读取：请另存为 UTF-8 编码",
      text: "第一季度港口费用为一百二十万元。",
    },
  },
  {
    // Too few Cyrillic words to tell Windows-1251 surely: read and flagged in a Linked folder.
    name: "Short Cyrillic.csv",
    bytes: () => encode("windows-1251", "Имя;Сумма\nОльга;1200\n"),
    outcome: {
      partly: "read as Windows-1251 — if the letters look wrong, save it as UTF-8",
      zh: "已按 Windows-1251 读取，如果文字显示有误，请另存为 UTF-8 编码",
      text: "1200",
    },
  },
  {
    // Strict UTF-8 with a stray control code (BEL) matches default order without flagging (#4032).
    name: "Bell.txt",
    bytes: () => `${FRENCH}\u0007${FRENCH}`,
    outcome: { read: "Réunion prévue" },
  },
  {
    // Text holding U+FFFD always carries the advice to save as UTF-8.
    name: "Damaged UTF-8.txt",
    bytes: () => {
      const broken = new Uint8Array(
        new TextEncoder().encode("第一季度港口费用为一百二十万元。\nSpring tides happen.\n"),
      );
      broken[broken.findIndex((byte) => byte >= 0xe0)] = 0xff;
      return broken;
    },
    outcome: {
      partly: "some characters couldn’t be read: save it as UTF-8",
      zh: "有些字符未能读取：请另存为 UTF-8 编码",
      text: "Spring tides happen.",
    },
  },
  {
    name: "Binary.txt",
    bytes: () => binaryBytes(4096),
    outcome: {
      refused: "binary",
      line: "It holds binary data, not text.",
      zh: "文件内容是二进制数据，不是文字。",
    },
  },
  {
    name: "Report.md",
    bytes: () => textPdf("Harbour dues rose in the first quarter."),
    outcome: {
      refused: "misnamed",
      line: "Its name doesn’t match its content: rename it to end in .pdf, then add it again.",
      zh: "文件名与内容不符：请把扩展名改为 .pdf，然后重新添加。",
    },
  },
  {
    name: "Minutes.txt",
    bytes: () => docxOf([{ text: "Minutes of the harbour board." }]),
    outcome: {
      refused: "misnamed",
      line: "Its name doesn’t match its content: rename it to end in .docx, then add it again.",
    },
  },
  {
    name: "Budget.xlsx",
    bytes: () => docxOf([{ text: "Not a workbook." }]),
    outcome: {
      refused: "misnamed",
      line: "Its name doesn’t match its content: rename it to end in .docx, then add it again.",
    },
  },
  {
    name: "Contract.pdf",
    bytes: () => docxOf([{ text: "A Word file under a PDF name." }]),
    outcome: {
      refused: "misnamed",
      line: "Its name doesn’t match its content: rename it to end in .docx, then add it again.",
    },
  },
  {
    name: "Scan.docx",
    bytes: () => textPdf("A PDF under a Word name."),
    outcome: {
      refused: "misnamed",
      line: "Its name doesn’t match its content: rename it to end in .pdf, then add it again.",
    },
  },
  {
    name: "Letter.docx",
    bytes: () => legacyOfficeFile(),
    outcome: {
      refused: "older-office",
      line: "An older Office file: save it as .docx, then add it again.",
      zh: "这是旧版 Office 文件：请另存为 .docx，然后重新添加。",
    },
  },
  {
    // A Word document embedded in it keeps its own WordDocument stream, below the workbook's.
    name: "Ledger with a letter.xlsx",
    bytes: () => compoundFile(["Workbook"], { MBD0001A2B3: ["WordDocument", "\u0001CompObj"] }),
    outcome: {
      refused: "older-office",
      line: "An older Office file: save it as .xlsx, then add it again.",
    },
  },
  {
    name: "Memo with a table.docx",
    bytes: () => compoundFile(["WordDocument", "1Table"], { ObjectPool: ["Workbook"] }),
    outcome: {
      refused: "older-office",
      line: "An older Office file: save it as .docx, then add it again.",
    },
  },
  {
    name: "PDF notes.txt",
    bytes: () => "%PDF-1.7 is the header every PDF starts with.\nThe rest is objects.\n",
    outcome: { read: "%PDF-1.7 is the header every PDF starts with." },
  },
  {
    name: "PDF syntax note.txt",
    bytes: () => "%PDF-1.4\n1 0 obj is how PDF objects begin in the file.\n",
    outcome: { read: "1 0 obj is how PDF objects begin" },
  },
  {
    name: "PDF endobj note.txt",
    bytes: () => "%PDF-1.4\n1 0 obj is how PDF objects start and end with endobj.\n",
    outcome: { read: "1 0 obj is how PDF objects start and end with endobj." },
  },
  {
    name: "PDF xref note.txt",
    bytes: () => "%PDF-1.4\nNotes on PDF structure:\nxref\ntrailer\n%%EOF\n",
    outcome: { read: "Notes on PDF structure:" },
  },
  {
    // Strict UTF-8 notes starting with PDF/RTF syntax read as text, never refused as misnamed.
    name: "PDF trailer note.txt",
    bytes: () =>
      "%PDF-1.7\nNotes on the PDF format.\n1 0 obj << /Type /Page >> is how a page starts.\ntrailer << /Size 10 /Root 1 0 R >> ends the file.\n",
    outcome: { read: "Notes on the PDF format." },
  },
  {
    name: "PDF startxref note.txt",
    bytes: () => "%PDF-1.4\n1 0 obj\n<< >>\nThese are my notes.\nstartxref\n116\n%%EOF\n",
    outcome: { read: "These are my notes." },
  },
  {
    name: "RTF spec note.txt",
    bytes: () => "{\\rtf1\\ansi Hello from the RTF spec\\par}\n",
    outcome: { read: "Hello from the RTF spec" },
  },
  {
    name: "Leading newline.md",
    bytes: () => {
      const pdf = textPdf("Harbour dues rose in the second quarter.");
      const withLeading = new Uint8Array(pdf.length + 1);
      withLeading[0] = 0x0a;
      withLeading.set(pdf, 1);
      return withLeading;
    },
    outcome: {
      refused: "misnamed",
      line: "Its name doesn’t match its content: rename it to end in .pdf, then add it again.",
    },
  },
  {
    name: "BOM PDF.txt",
    bytes: () => {
      const pdf = textPdf("Harbour dues rose in the third quarter.");
      const withBom = new Uint8Array(pdf.length + 3);
      withBom.set([0xef, 0xbb, 0xbf], 0);
      withBom.set(pdf, 3);
      return withBom;
    },
    outcome: {
      refused: "misnamed",
      line: "Its name doesn’t match its content: rename it to end in .pdf, then add it again.",
    },
  },
  {
    name: "Padded PDF.txt",
    bytes: () => {
      const pdf = textPdf("Harbour dues rose in the fourth quarter.");
      const pad = 2000;
      const withSpaces = new Uint8Array(pdf.length + pad);
      withSpaces.fill(0x20, 0, pad);
      withSpaces.set(pdf, pad);
      return withSpaces;
    },
    outcome: {
      refused: "misnamed",
      line: "Its name doesn’t match its content: rename it to end in .pdf, then add it again.",
    },
  },
  {
    name: "Locked.docx",
    bytes: () => encryptedOfficeFile(),
    outcome: {
      refused: "password",
      line: "Password-protected. Remove the password and add it again.",
    },
  },
  {
    name: "Empty.txt",
    bytes: () => "",
    outcome: { refused: "empty", line: "There’s no text in it.", zh: "里面没有文字。" },
  },
  {
    name: "Blank lines.md",
    bytes: () => "  \n\n\t\n",
    outcome: { refused: "empty", line: "There’s no text in it." },
  },
  {
    name: "Empty.csv",
    bytes: () => "",
    outcome: { refused: "empty", line: "There’s no text in it." },
  },
  {
    name: "Empty page.html",
    bytes: () => "<html><body></body></html>",
    outcome: { refused: "empty", line: "There’s no text in it." },
  },
  {
    name: "Blank.xlsx",
    bytes: () => xlsxOf([{ name: "Sheet1", rows: [] }]),
    outcome: {
      refused: "empty-sheets",
      line: "Its sheets have no cells with anything in them.",
      zh: "工作表中没有任何内容。",
    },
  },
  {
    name: "Photos.pptx",
    bytes: () => pptxOf({ slides: [{ shapes: PICTURE_ONLY }] }),
    outcome: {
      refused: "empty-pictures",
      line: "There’s no text in it. Pictures in a file with no other text aren’t read.",
      zh: "里面没有文字；只有图片的文件不会识别。",
    },
  },
  {
    name: "Scanned.pdf",
    bytes: () => buildPdf([{ image: true }]),
    outcome: {
      refused: "scan",
      line: "A scan with no text that could be recognized (handwriting or a picture, say).",
    },
  },
  {
    // That it is a scan is what to act on, said first; its attachment is said after it.
    name: "Scanned with attachment.pdf",
    bytes: () =>
      buildPdf([{ image: true }], { attachments: [{ name: "Ledger.xlsx", data: "not read" }] }),
    outcome: {
      refused: "scan",
      line: "A scan with no text that could be recognized (handwriting or a picture, say). Also, the attached file “Ledger.xlsx” wasn’t read.",
      zh: "扫描件，未识别出文字（可能是手写内容或图片）。另外，附件“Ledger.xlsx”未读取。",
      tools:
        'A scan with no text that could be recognized. The file "Ledger.xlsx" attached to it wasn\'t read.',
    },
  },
  {
    name: "Attached.pdf",
    bytes: () =>
      textPdf("Harbour dues: see the attached ledger.", {
        attachments: [{ name: "Ledger.xlsx", data: "not read" }],
      }),
    outcome: {
      partly: "the attached file “Ledger.xlsx” wasn’t read",
      zh: "附件“Ledger.xlsx”未读取",
      text: "see the attached ledger",
    },
  },
  {
    name: "Embedded.docx",
    bytes: () =>
      docxOf([{ text: "The figures are in the table below." }], {
        embedded: [
          { name: "Microsoft_Excel_Worksheet.xlsx", data: xlsxOf([{ name: "S", rows: [["1"]] }]) },
        ],
      }),
    outcome: {
      partly: "the embedded file “Microsoft_Excel_Worksheet.xlsx” wasn’t read",
      zh: "嵌入的文件“Microsoft_Excel_Worksheet.xlsx”未读取",
      text: "figures are in the table below",
    },
  },
];

/** The Document's text, its Units joined. */
async function textOf(core: Core, documentId: string): Promise<string> {
  const { pages } = await core.readDocumentText(documentId);
  return pages.map((page) => page.text).join("\n");
}

describe("Odd files say what became of them (#4032)", () => {
  test("each reads, reads in part with one line, or is refused in plain words", async () => {
    const folder = await createSourceFolder();
    for (const { name, bytes } of CASES) await writeSourceFile(folder, name, bytes());
    const core = startCore(await createTempDataFolder());
    const documents = await linkAndProcess(core, folder);
    const unread = await core.listUnreadFiles(null);

    for (const { name, outcome } of CASES) {
      const document = documents.find((each) => each.path.endsWith(`/${name}`));
      expect.soft(document, name).toBeDefined();
      if (!document) continue;
      const file = unread.find((each) => each.documentId === document.id);
      if ("read" in outcome) {
        expect.soft(document.status, name).toBe("ready");
        expect.soft(file, name).toBeUndefined();
        const text = await textOf(core, document.id);
        for (const line of outcome.read.split("\n").filter(Boolean)) {
          expect.soft(text, name).toContain(line);
        }
      } else if ("partly" in outcome) {
        expect.soft(document.status, name).toBe("ready");
        expect.soft(file?.reason, name).toBe("parts");
        expect.soft(file && unreadFileText(file, en), name).toBe(`${name}: ${outcome.partly}`);
        if (outcome.zh)
          expect.soft(file && unreadFileText(file, zh), name).toBe(`${name}：${outcome.zh}`);
        if (outcome.text)
          expect.soft(await textOf(core, document.id), name).toContain(outcome.text);
      } else {
        expect.soft(["failed", "no-text"], name).toContain(document.status);
        expect.soft(file?.reason, name).toBe(outcome.refused);
        expect.soft(file && unreadFileText(file, en), name).toBe(`${name}: ${outcome.line}`);
        if (outcome.zh)
          expect.soft(file && unreadFileText(file, zh), name).toBe(`${name}：${outcome.zh}`);
        if (outcome.tools) expect.soft(notReadLineOfDocument(document), name).toBe(outcome.tools);
        expect.soft((await core.readDocumentText(document.id)).pages, name).toEqual([]);
      }
    }
    core.close();
  });

  test("an added unsure file says Read as {encoding}, and a U+FFFD file always says save as UTF-8", async () => {
    const folder = await createSourceFolder();
    const brokenUtf8 = new Uint8Array(
      new TextEncoder().encode("第一季度港口费用为一百二十万元。\nSpring tides happen.\n"),
    );
    brokenUtf8[brokenUtf8.findIndex((byte) => byte >= 0xe0)] = 0xff;
    const addedPrices = await writeSourceFile(
      folder,
      "Prices.md",
      encode("windows-1252", "# Tarifs\n\nCafé crème : 3,50 €\nThé glacé : 4,20 €\n"),
    );
    const addedBroken = await writeSourceFile(folder, "Broken UTF-8.txt", brokenUtf8);
    const core = startCore(await createTempDataFolder());
    try {
      await addAndProcess(core, [addedPrices, addedBroken]);
      const unread = await core.listUnreadFiles(null);
      const prices = unread.find((each) => each.name === "Prices.md");
      const broken = unread.find((each) => each.name === "Broken UTF-8.txt");
      expect(prices && unreadFileText(prices, en)).toBe(
        "Prices.md: read as Windows-1252 — if the letters look wrong, save it as UTF-8 and add it again",
      );
      expect(prices && unreadFileText(prices, zh)).toBe(
        "Prices.md：已按 Windows-1252 读取，如果文字显示有误，请另存为 UTF-8 编码，然后重新添加",
      );
      expect(broken && unreadFileText(broken, en)).toBe(
        "Broken UTF-8.txt: some characters couldn’t be read: save it as UTF-8 and add it again",
      );
      expect(broken && unreadFileText(broken, zh)).toBe(
        "Broken UTF-8.txt：有些字符未能读取：请另存为 UTF-8 编码，然后重新添加",
      );
    } finally {
      core.close();
    }
  });
});

describe("A skipped file's line follows why it was skipped (#4032)", () => {
  test("a broken link, a name with no extension or spaces after it, and an old Word file", async () => {
    const folder = await createSourceFolder();
    const gone = join(folder, "Gone.pdf");
    await symlink(join(folder, "Nowhere.pdf"), gone);
    const files = [
      gone,
      await writeSourceFile(folder, "README", "Read me first.\n"),
      await writeSourceFile(folder, "Report.pdf ", textPdf("Harbour dues.")),
      await writeSourceFile(folder, "Letter.doc", "not read"),
    ];
    const core = startCore(await createTempDataFolder());

    const { skipped } = await core.addDocuments(files);

    expect(skipped.map(({ reason }) => reason)).toEqual([
      "broken-link",
      "no-extension",
      "extension-spaces",
      "unsupported-type",
    ]);
    const lines = (language: typeof en) =>
      skipped.map(({ path, reason }) => {
        const step = skippedStep(path.slice(folder.length + 1), reason);
        return language(step.message, step.params);
      });
    expect(lines(en)).toEqual([
      "It’s a link to a file that’s gone: add the file itself",
      "Its name has no extension, such as .pdf: rename it, then add it",
      "Its name has spaces after .pdf: remove them, then add it",
      "Save it as .docx in Word, then add it",
    ]);
    expect(lines(zh)).toEqual([
      "链接指向的文件已不存在：请添加原文件",
      "文件名没有扩展名（如 .pdf）：请重命名，然后再添加",
      "文件名在 .pdf 后有空格：请删除空格，然后再添加",
      "请在 Word 中另存为 .docx，然后再添加",
    ]);
  });
});

describe("A library an older version read is put right at the next start (#4032)", () => {
  test("a text it read in the wrong encoding is read again, a file it refused says what it is, and a ready Document never becomes failed on upgrade", async () => {
    const folder = await createSourceFolder();
    await writeSourceFile(folder, "French report.txt", encode("windows-1252", FRENCH));
    await writeSourceFile(folder, "Report.md", textPdf("Harbour dues rose."));
    const keptReady = await writeSourceFile(folder, "Export.txt", "Ledger notes for the quay.\n");
    const hiveBytes = new Uint8Array([
      0x31, 0x01, 0x4a, 0x6f, 0x73, 0xe9, 0x02, 0x41, 0x6e, 0x61, 0x01, 0x4d, 0x61, 0x64, 0x72,
      0x69, 0x64, 0x0a, 0x32, 0x01, 0x4c, 0x75, 0x69, 0x73, 0x02, 0x45, 0x76, 0x61, 0x01, 0x53,
      0x65, 0x76, 0x69, 0x6c, 0x6c, 0x61, 0x0a,
    ]);
    const hiveFile = await writeSourceFile(folder, "Hive.txt", decodeDefaultOrder(hiveBytes) ?? "");
    const dataDir = await createTempDataFolder();
    const first = startCore(dataDir);
    const documents = await linkAndProcess(first, folder);
    first.close();
    const french = documents.find((each) => each.name === "French report");
    const pdf = documents.find((each) => each.name === "Report");
    const existingReady = documents.find((each) => each.name === "Export");
    const hiveDoc = documents.find((each) => each.name === "Hive");
    if (!french || !pdf || !existingReady || !hiveDoc)
      throw new Error("The files aren't Documents.");
    // Rewind to version 33: the previously failed PDF gets its misnamed reason, while already-ready
    // Documents (even if the new extractor refuses the same bytes as binary, or reads Hive control
    // bytes) stay ready and keep their Passages.
    const bytes = binaryBytes(4096);
    await writeFile(keptReady, bytes);
    await writeFile(hiveFile, hiveBytes);
    const { mtimeMs } = await stat(keptReady);
    const hiveStat = await stat(hiveFile);
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    try {
      db.run("UPDATE documents SET processing_version = 33");
      db.run("UPDATE documents SET status = 'failed', failure_reason = 'unreadable' WHERE id = ?", [
        pdf.id,
      ]);
      db.run("UPDATE documents SET content_hash = ?, size = ?, file_mtime_ms = ? WHERE id = ?", [
        sha256(bytes),
        BigInt(bytes.length),
        mtimeMs,
        existingReady.id,
      ]);
      db.run("UPDATE documents SET content_hash = ?, size = ?, file_mtime_ms = ? WHERE id = ?", [
        sha256(hiveBytes),
        BigInt(hiveBytes.length),
        hiveStat.mtimeMs,
        hiveDoc.id,
      ]);
    } finally {
      db.close();
    }

    const second = startCore(dataDir);
    const read: string[] = [];
    second.on("document.status", (document) => {
      if (document.status === "extracting") read.push(document.id);
    });
    const [again, refused, kept, keptHive] = await waitForProcessing(second, [
      french.id,
      pdf.id,
      existingReady.id,
      hiveDoc.id,
    ]);

    expect(new Set(read)).toEqual(new Set([french.id, pdf.id, existingReady.id, hiveDoc.id]));
    expect(again?.status).toBe("ready");
    expect(await textOf(second, french.id)).toContain("Réunion prévue à l’hôtel de ville");
    expect(refused?.failure).toMatchObject({ reason: "misnamed", contentKind: "pdf" });
    expect(kept?.status).toBe("ready");
    expect(kept?.failure).toBeNull();
    expect(await searchedFor(second, "quay", existingReady.id)).toHaveLength(1);
    expect(keptHive?.status).toBe("ready");
    expect(keptHive?.failure).toBeNull();
    expect(await searchedFor(second, "Madrid", hiveDoc.id)).toHaveLength(1);
    second.close();
  });

  test("a text whose new reading isn't sure keeps the Passages a User may have cited", async () => {
    // Four Cyrillic words: Windows-1251 by the evidence in them, but not surely.
    const bytes = encode("windows-1251", "Имя;Сумма\nОльга;1200\n");
    const folder = await createSourceFolder();
    // As the version before read the bytes: not UTF-8 nor GB18030, so UTF-8 with what it couldn't read.
    const file = await writeSourceFile(folder, "Payroll.csv", new TextDecoder().decode(bytes));
    const dataDir = await createTempDataFolder();
    const first = startCore(dataDir);
    const [document] = await linkAndProcess(first, folder);
    if (!document) throw new Error("The file isn't a Document.");
    const before = await searchedFor(first, "1200", document.id);
    first.close();
    await writeFile(file, bytes);
    const { mtimeMs } = await stat(file);
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    try {
      db.run(
        `UPDATE documents SET processing_version = 33, text_encoding = NULL, content_hash = ?, size = ?, file_mtime_ms = ?
         WHERE id = ?`,
        [sha256(bytes), BigInt(bytes.length), mtimeMs, document.id],
      );
    } finally {
      db.close();
    }

    const second = startCore(dataDir);
    const read: string[] = [];
    second.on("document.status", (each) => {
      if (each.status === "extracting") read.push(each.id);
    });
    const [kept] = await waitForProcessing(second, [document.id]);

    expect(read).toEqual([document.id]);
    expect(kept?.status).toBe("ready");
    // Stored Passages stay, and text_encoding stays NULL so the viewer decodes as main did.
    expect(kept?.textEncoding).toBeNull();
    // The kept text was read under no encoding, so none is named: its characters may be wrong.
    expect(kept?.unreadParts).toMatchObject({ characters: true });
    expect(kept?.unreadParts?.encoding).toBeUndefined();
    expect(before).toHaveLength(1);
    expect(await searchedFor(second, "1200", document.id)).toEqual(before);
    const [unread] = await second.listUnreadFiles(null);
    expect(unread && unreadFileText(unread, en)).toBe(
      "Payroll.csv: some characters couldn’t be read: save it as UTF-8",
    );
    expect(unread && unreadFileText(unread, zh)).toBe(
      "Payroll.csv：有些字符未能读取：请另存为 UTF-8 编码",
    );
    // The viewer decodes with textEncoding=null (as main did), matching the kept Passage quote.
    const viewed = extractCsv(await readFile(file), undefined, kept?.textEncoding);
    expect(quoteInUnits(viewed.units, "1200")).not.toBeNull();
    second.close();
  });

  test("upgrade re-read over a version-33 library of strict UTF-8/GB18030/UTF-16 files changes 0 Passages and adds 0 new lines", async () => {
    const brokenUtf8 = new Uint8Array(
      new TextEncoder().encode("第一季度港口费用为一百二十万元。\nSpring tides happen.\n"),
    );
    const lead = brokenUtf8.findIndex((byte) => byte >= 0xe0);
    brokenUtf8[lead] = 0xff;
    const corpus: { name: string; bytes: Uint8Array; expectsFlag?: boolean }[] = [
      { name: "Math.txt", bytes: new TextEncoder().encode("ϵ > 0 implies δ > 0\n") },
      { name: "Basketball.txt", bytes: encode("gb18030", "篮球：￥4717.00\n") },
      { name: "Coverage.txt", bytes: encode("gb18030", "网络覆盖\n") },
      { name: "Units.txt", bytes: new TextEncoder().encode("Cell value: 73 μg\nFilter: 5 μm\n") },
      { name: "Hawaiian.txt", bytes: new TextEncoder().encode("Hawaiʻi — ʻōlelo Hawaiʻi\n") },
      { name: "Pinyin.txt", bytes: new TextEncoder().encode("nǐ hǎo Běijīng Shànghǎi lǚyóu\n") },
      { name: "Russian area.txt", bytes: new TextEncoder().encode("Квартира: площадь 48,5 м².\n") },
      { name: "Emoji.txt", bytes: new TextEncoder().encode("Café ☕️ Über ❤️\n") },
      { name: "Yunnan.txt", bytes: encode("gb18030", "海、滇池、泸沽\n") },
      { name: "Russian in GBK.txt", bytes: encode("gb18030", "俄语Прив\n") },
      { name: "Editors.txt", bytes: encode("gb18030", "VS Code或Cursor编辑器\nA和B\n") },
      { name: "Kana.txt", bytes: encode("gb18030", "文テレビ档\n关カワイイ闭\n") },
      { name: "Totoro GBK.txt", bytes: encode("gb18030", "推荐《となりのトトロ》。\n") },
      { name: "Kawaii GBK.txt", bytes: encode("gb18030", "我们公司かわいい\n") },
      {
        name: "Japanese study note GBK.txt",
        bytes: encode(
          "gb18030",
          "日语学习笔记：ありがとう、おはようございます。明日の会議よろしくお願いします。\n",
        ),
      },
      { name: "Li test GBK.txt", bytes: encode("gb18030", "李測test\n") },
      { name: "Printer paper GBK.txt", bytes: encode("gb18030", "谢伟の打印纸\n") },
      { name: "Tape area GBK.txt", bytes: encode("gb18030", "胶带面积：252の\n") },
      {
        name: "Backspaces.txt",
        bytes: new TextEncoder().encode("Status: ok\u0008\u0008OK done\nN\u0008NAME\n"),
      },
      { name: "GBK note.txt", bytes: encode("gb18030", CHINESE) },
      { name: "UTF-8 Chinese.md", bytes: new TextEncoder().encode(`# 港口\n\n${CHINESE}`) },
      { name: "UTF-8 French.txt", bytes: new TextEncoder().encode(FRENCH) },
      { name: "Marked UTF-16.txt", bytes: utf16(CHINESE, "le", true) },
      { name: "One bad UTF-8 byte.txt", bytes: brokenUtf8, expectsFlag: true },
    ];
    const folder = await createSourceFolder();
    const paths = new Map<string, string>();
    for (const item of corpus) {
      // Seed the version-33 library with the exact text main produced for each file.
      const mainText = decodeDefaultOrder(item.bytes);
      if (mainText === null) throw new Error(`main should read ${item.name}`);
      paths.set(item.name, await writeSourceFile(folder, item.name, mainText));
    }
    const dataDir = await createTempDataFolder();
    const first = startCore(dataDir);
    const initial = await linkAndProcess(first, folder);
    const beforePassages = new Map<string, { id: string; text: string }[]>();
    for (const doc of initial) {
      const { pages } = await first.readDocumentText(doc.id);
      beforePassages.set(
        doc.id,
        pages.map((page, idx) => ({ id: `${doc.id}:${idx}`, text: page.text })),
      );
    }
    first.close();

    // Put the real original bytes on disk and rewind the database to version 33 (text_encoding NULL).
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    const passageIdsBefore = new Map<string, string[]>();
    try {
      for (const item of corpus) {
        const doc = initial.find((each) => each.path.endsWith(`/${item.name}`));
        const filePath = paths.get(item.name);
        if (!doc || !filePath) throw new Error(`missing ${item.name}`);
        await writeFile(filePath, item.bytes);
        const { mtimeMs } = await stat(filePath);
        const hash = sha256(item.bytes);
        const rows = db.all<{ id: string }>(
          "SELECT id FROM passages WHERE document_id = ? AND deleted_at IS NULL ORDER BY position",
          [doc.id],
        );
        passageIdsBefore.set(
          doc.id,
          rows.map((r) => r.id),
        );
        db.run("UPDATE passages SET content_hash = ? WHERE document_id = ?", [hash, doc.id]);
        db.run("UPDATE document_pages SET content_hash = ? WHERE document_id = ?", [hash, doc.id]);
        db.run(
          `UPDATE documents SET processing_version = 33, text_encoding = NULL,
             content_hash = ?, size = ?, file_mtime_ms = ?
           WHERE id = ?`,
          [hash, BigInt(item.bytes.length), mtimeMs, doc.id],
        );
      }
    } finally {
      db.close();
    }

    const second = startCore(dataDir);
    try {
      const after = await waitForProcessing(
        second,
        initial.map((doc) => doc.id),
      );
      const dbAfter = openDatabase(join(dataDir, DATABASE_FILE));
      let changedDocuments = 0;
      try {
        for (const doc of after) {
          expect(doc.status, doc.name).toBe("ready");
          const rows = dbAfter.all<{ id: string }>(
            "SELECT id FROM passages WHERE document_id = ? AND deleted_at IS NULL ORDER BY position",
            [doc.id],
          );
          const idsNow = rows.map((r) => r.id);
          if (JSON.stringify(idsNow) !== JSON.stringify(passageIdsBefore.get(doc.id))) {
            changedDocuments++;
          }
          const { pages } = await second.readDocumentText(doc.id);
          const beforeText = beforePassages.get(doc.id)?.map((p) => p.text);
          expect(
            pages.map((p) => p.text),
            doc.name,
          ).toEqual(beforeText);
        }
      } finally {
        dbAfter.close();
      }
      expect(changedDocuments).toBe(0);
      for (const item of corpus) {
        const doc = after.find((each) => each.path.endsWith(`/${item.name}`));
        if (!item.expectsFlag) expect(doc?.unreadParts, item.name).toBeNull();
      }
      const editors = initial.find((each) => each.name === "Editors");
      expect(editors).toBeDefined();
      expect(await searchedFor(second, "编辑器", editors?.id ?? "")).toHaveLength(1);
    } finally {
      second.close();
    }
  });

  test("upgrade replaces a ready Document's wrong GB18030 reading with its sure Western reading while leaving a Chinese GB18030 Document untouched", async () => {
    const germanText =
      "Die Prüfung der Bücher für März ist abgeschlossen.\nÜbermorgen früh beginnt die jährliche Prüfung im Werk.\n";
    const germanBytes = encode("windows-1252", germanText);
    const chineseBytes = encode("gb18030", CHINESE);
    const wrongGbReading = decodeDefaultOrder(germanBytes);
    const chineseReading = decodeDefaultOrder(chineseBytes);
    if (!wrongGbReading || !chineseReading) throw new Error("expected strict GB18030 readings");
    expect(wrongGbReading).toContain("Pr黤ung");
    expect(chineseReading).toBe(CHINESE);

    const folder = await createSourceFolder();
    const germanPath = await writeSourceFile(folder, "Pruefung.txt", wrongGbReading);
    const chinesePath = await writeSourceFile(folder, "Chinese.txt", chineseReading);
    const dataDir = await createTempDataFolder();
    const first = startCore(dataDir);
    const initial = await linkAndProcess(first, folder);
    const germanDoc = initial.find((each) => each.path === germanPath);
    const chineseDoc = initial.find((each) => each.path === chinesePath);
    if (!germanDoc || !chineseDoc) throw new Error("missing initial Documents");
    expect(await textOf(first, germanDoc.id)).toContain("Pr黤ung");
    expect(await searchedFor(first, "Prüfung", germanDoc.id)).toEqual([]);
    expect(await textOf(first, chineseDoc.id)).toBe(CHINESE.trimEnd());
    first.close();

    // Write the original bytes back and rewind both Documents to version 33 (`text_encoding = NULL`).
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    let chinesePassagesBefore: { id: string; text: string }[] = [];
    let germanPassagesBefore: { id: string; text: string }[] = [];
    try {
      for (const [doc, filePath, bytes] of [
        [germanDoc, germanPath, germanBytes],
        [chineseDoc, chinesePath, chineseBytes],
      ] as const) {
        await writeFile(filePath, bytes);
        const { mtimeMs } = await stat(filePath);
        const hash = sha256(bytes);
        const rows = db.all<{ id: string; text: string }>(
          "SELECT id, text FROM passages WHERE document_id = ? AND deleted_at IS NULL ORDER BY position",
          [doc.id],
        );
        if (doc.id === chineseDoc.id) chinesePassagesBefore = rows;
        else germanPassagesBefore = rows;
        db.run("UPDATE passages SET content_hash = ? WHERE document_id = ?", [hash, doc.id]);
        db.run("UPDATE document_pages SET content_hash = ? WHERE document_id = ?", [hash, doc.id]);
        db.run(
          `UPDATE documents SET processing_version = 33, text_encoding = NULL,
             content_hash = ?, size = ?, file_mtime_ms = ?
           WHERE id = ?`,
          [hash, BigInt(bytes.length), mtimeMs, doc.id],
        );
      }
    } finally {
      db.close();
    }
    expect(germanPassagesBefore).toHaveLength(1);
    expect(chinesePassagesBefore).toHaveLength(1);

    const second = startCore(dataDir);
    try {
      const [germanAfter, chineseAfter] = await waitForProcessing(second, [
        germanDoc.id,
        chineseDoc.id,
      ]);
      expect(germanAfter?.status).toBe("ready");
      expect(germanAfter?.unreadParts).toBeNull();
      expect(germanAfter?.textEncoding).toBe("windows-1252");
      expect(await textOf(second, germanDoc.id)).toBe(germanText.trimEnd());
      expect(await searchedFor(second, "Prüfung", germanDoc.id)).toHaveLength(1);
      expect(decodeDocumentText(germanBytes, germanAfter?.textEncoding)).toBe(germanText);

      expect(chineseAfter?.status).toBe("ready");
      expect(chineseAfter?.unreadParts).toBeNull();
      expect(chineseAfter?.textEncoding).toBe("gb18030");
      expect(await textOf(second, chineseDoc.id)).toBe(CHINESE.trimEnd());

      const dbAfter = openDatabase(join(dataDir, DATABASE_FILE));
      try {
        const germanPassagesAfter = dbAfter.all<{ id: string; text: string }>(
          "SELECT id, text FROM passages WHERE document_id = ? AND deleted_at IS NULL ORDER BY position",
          [germanDoc.id],
        );
        const chinesePassagesAfter = dbAfter.all<{ id: string; text: string }>(
          "SELECT id, text FROM passages WHERE document_id = ? AND deleted_at IS NULL ORDER BY position",
          [chineseDoc.id],
        );
        expect(germanPassagesAfter).toHaveLength(1);
        expect(germanPassagesAfter[0]?.id).not.toBe(germanPassagesBefore[0]?.id);
        expect(germanPassagesAfter[0]?.text).toContain("Prüfung");
        // Real Chinese GB18030 Document beside it is untouched: 0 Passages changed.
        expect(chinesePassagesAfter).toEqual(chinesePassagesBefore);
      } finally {
        dbAfter.close();
      }
    } finally {
      second.close();
    }
  });

  test("same-bytes upgrade refusal is kept silent only for text binary/misnamed; a failing PDF or Word re-read records its failure", async () => {
    const folder = await createSourceFolder();
    const pdfPath = await writeSourceFile(
      folder,
      "Harbour.pdf",
      textPdf("Harbour dues rose in the second quarter."),
    );
    const docxPath = await writeSourceFile(
      folder,
      "Budget.docx",
      docxOf([{ text: "Annual berth maintenance budget approved." }]),
    );
    const textPath = await writeSourceFile(
      folder,
      "LegacyNote.txt",
      "Harbour tide schedule before upgrade.\n",
    );
    const dataDir = await createTempDataFolder();
    const first = startCore(dataDir);
    const initial = await linkAndProcess(first, folder);
    const pdfDoc = initial.find((each) => each.path === pdfPath);
    const docxDoc = initial.find((each) => each.path === docxPath);
    const textDoc = initial.find((each) => each.path === textPath);
    if (!pdfDoc || !docxDoc || !textDoc) throw new Error("missing initial Documents");
    expect(await searchedFor(first, "Harbour dues", pdfDoc.id)).toHaveLength(1);
    expect(await searchedFor(first, "maintenance budget", docxDoc.id)).toHaveLength(1);
    expect(await searchedFor(first, "tide schedule", textDoc.id)).toHaveLength(1);
    first.close();

    // Simulate a same-bytes upgrade re-read where PDF and Word fail extraction, while the text
    // file's bytes are now refused as misnamed (a real PDF sitting under a .txt extension).
    const brokenPdf = new TextEncoder().encode("%PDF-1.4\nnot a readable pdf body\n");
    const brokenDocx = new TextEncoder().encode("not a readable zip or docx archive\n");
    const misnamedTxt = textPdf("Misnamed PDF bytes under .txt extension.");
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    try {
      for (const [doc, filePath, bytes] of [
        [pdfDoc, pdfPath, brokenPdf],
        [docxDoc, docxPath, brokenDocx],
        [textDoc, textPath, misnamedTxt],
      ] as const) {
        await writeFile(filePath, bytes);
        const { mtimeMs } = await stat(filePath);
        const hash = sha256(bytes);
        db.run("UPDATE passages SET content_hash = ? WHERE document_id = ?", [hash, doc.id]);
        db.run("UPDATE document_pages SET content_hash = ? WHERE document_id = ?", [hash, doc.id]);
        db.run(
          `UPDATE documents SET processing_version = 1, content_hash = ?, size = ?, file_mtime_ms = ?
           WHERE id = ?`,
          [hash, BigInt(bytes.length), mtimeMs, doc.id],
        );
      }
    } finally {
      db.close();
    }

    const second = startCore(dataDir);
    try {
      const [pdfAfter, docxAfter, textAfter] = await waitForProcessing(second, [
        pdfDoc.id,
        docxDoc.id,
        textDoc.id,
      ]);
      // PDF and Word keep their last good Passages searchable, AND surface the failure (never silenced).
      expect(pdfAfter?.status).toBe("failed");
      expect(pdfAfter?.failure).not.toBeNull();
      expect(await searchedFor(second, "Harbour dues", pdfDoc.id)).toHaveLength(1);
      expect(docxAfter?.status).toBe("failed");
      expect(docxAfter?.failure).not.toBeNull();
      expect(await searchedFor(second, "maintenance budget", docxDoc.id)).toHaveLength(1);

      // Text file's same-bytes misnamed refusal keeps its Passages without failing or repeating.
      expect(textAfter?.status).toBe("ready");
      expect(textAfter?.failure).toBeNull();
      expect(await searchedFor(second, "tide schedule", textDoc.id)).toHaveLength(1);

      const dbAfter = openDatabase(join(dataDir, DATABASE_FILE));
      try {
        const versions = Object.fromEntries(
          dbAfter
            .all<{ id: string; processing_version: number }>(
              "SELECT id, processing_version FROM documents",
            )
            .map((row) => [row.id, row.processing_version]),
        );
        expect(versions[pdfDoc.id]).toBe(1);
        expect(versions[docxDoc.id]).toBe(1);
        expect(versions[textDoc.id]).toBe(PROCESSING_VERSION);
      } finally {
        dbAfter.close();
      }
    } finally {
      second.close();
    }
  });

  test("a Citation to a Passage replaced on upgrade reports not-found for old garbled text and stays found for unchanged words", async () => {
    const russianBytes = encode("windows-1251", RUSSIAN);
    const frenchBytes = encode("windows-1252", FRENCH);
    const oldRussianText = decodeDefaultOrder(russianBytes);
    const oldFrenchText = decodeDefaultOrder(frenchBytes);
    if (!oldRussianText || !oldFrenchText)
      throw new Error("previous default should decode both files");

    const folder = await createSourceFolder();
    const russianPath = await writeSourceFile(folder, "Russian report.txt", oldRussianText);
    const frenchPath = await writeSourceFile(folder, "French note.txt", oldFrenchText);
    const dataDir = await createTempDataFolder();
    const first = startCore(dataDir);
    const initial = await linkAndProcess(first, folder);
    const russian = initial.find((each) => each.name === "Russian report");
    const french = initial.find((each) => each.name === "French note");
    if (!russian || !french) throw new Error("Missing Documents.");

    const oldRussianQuote = oldRussianText.slice(0, 12);
    const oldGarbledFrenchQuote = "caf\ufffd de la gare";
    const unchangedFrenchQuote = "de la gare ouvre";

    expect(
      await first.recheckCitation({
        mindId: null,
        documentId: russian.id,
        pageFrom: 1,
        pageTo: 1,
        quote: oldRussianQuote,
      }),
    ).toMatchObject({ check: "found" });
    expect(
      await first.recheckCitation({
        mindId: null,
        documentId: french.id,
        pageFrom: 1,
        pageTo: 1,
        quote: oldGarbledFrenchQuote,
      }),
    ).toMatchObject({ check: "found" });
    expect(
      await first.recheckCitation({
        mindId: null,
        documentId: french.id,
        pageFrom: 1,
        pageTo: 1,
        quote: unchangedFrenchQuote,
      }),
    ).toMatchObject({ check: "found" });
    first.close();

    // Put the original non-UTF-8 bytes on disk and rewind to version 33 (text_encoding = NULL).
    await writeFile(russianPath, russianBytes);
    await writeFile(frenchPath, frenchBytes);
    const russianStat = await stat(russianPath);
    const frenchStat = await stat(frenchPath);
    const russianHash = sha256(russianBytes);
    const frenchHash = sha256(frenchBytes);
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    try {
      for (const [id, hash, size, mtimeMs] of [
        [russian.id, russianHash, BigInt(russianBytes.length), russianStat.mtimeMs],
        [french.id, frenchHash, BigInt(frenchBytes.length), frenchStat.mtimeMs],
      ] as const) {
        db.run("UPDATE passages SET content_hash = ? WHERE document_id = ?", [hash, id]);
        db.run("UPDATE document_pages SET content_hash = ? WHERE document_id = ?", [hash, id]);
        db.run(
          `UPDATE documents SET processing_version = 33, text_encoding = NULL,
             content_hash = ?, size = ?, file_mtime_ms = ?
           WHERE id = ?`,
          [hash, size, mtimeMs, id],
        );
      }
    } finally {
      db.close();
    }

    const second = startCore(dataDir);
    try {
      const [upgradedRussian, upgradedFrench] = await waitForProcessing(second, [
        russian.id,
        french.id,
      ]);
      expect(upgradedRussian?.textEncoding).toBe("windows-1251");
      expect(upgradedFrench?.textEncoding).toBe("windows-1252");

      // Garbled pre-upgrade quotes no longer exist in the replaced Passages -> clearly not-found.
      expect(
        await second.recheckCitation({
          mindId: null,
          documentId: russian.id,
          pageFrom: 1,
          pageTo: 1,
          quote: oldRussianQuote,
          contentHash: russianHash,
        }),
      ).toMatchObject({ check: "not-found", checkReason: "quote-not-on-pages" });
      expect(
        await second.recheckCitation({
          mindId: null,
          documentId: french.id,
          pageFrom: 1,
          pageTo: 1,
          quote: oldGarbledFrenchQuote,
          contentHash: frenchHash,
        }),
      ).toMatchObject({ check: "not-found", checkReason: "quote-not-on-pages" });

      // Words unchanged by the encoding fix stay found and highlight in the new viewer text.
      expect(
        await second.recheckCitation({
          mindId: null,
          documentId: french.id,
          pageFrom: 1,
          pageTo: 1,
          quote: unchangedFrenchQuote,
          contentHash: frenchHash,
        }),
      ).toMatchObject({ check: "found" });
      const viewedRussian = decodeDocumentText(
        await readFile(russianPath),
        upgradedRussian?.textEncoding,
      );
      expect(viewedRussian).toContain("Встреча назначена на понедельник");
      const viewedFrench = decodeDocumentText(
        await readFile(frenchPath),
        upgradedFrench?.textEncoding,
      );
      expect(findQuote(viewedFrench ?? "", unchangedFrenchQuote)).not.toBeNull();
    } finally {
      second.close();
    }
  });

  test("one text: every class's Citation quote highlights in the viewer, and pre-change Documents open as before", async () => {
    const folder = await createSourceFolder();
    const brokenUtf8 = new Uint8Array(
      new TextEncoder().encode("第一季度港口费用为一百二十万元。\nSpring tides happen.\n"),
    );
    brokenUtf8[brokenUtf8.findIndex((byte) => byte >= 0xe0)] = 0xff;
    const damagedGbkFull = encode("gb18030", CHINESE);
    const damagedGbk = damagedGbkFull.subarray(0, damagedGbkFull.length - 2);
    const classes: {
      name: string;
      bytes: Uint8Array;
      expectedEncoding: string;
      quote: string;
    }[] = [
      {
        name: "Russian note.txt",
        bytes: encode("windows-1251", RUSSIAN),
        expectedEncoding: "windows-1251",
        quote: "Встреча назначена на понедельник",
      },
      {
        name: "Polish memo.md",
        bytes: encode("windows-1250", `# Notatka\n\n${POLISH}`),
        expectedEncoding: "windows-1250",
        quote: "Spotkanie odbędzie się w poniedziałek",
      },
      {
        name: "Latin names.csv",
        bytes: encode(
          "windows-1252",
          "Name,Ville\nRené,Montréal\nZoé,Côté\nAndré,Chloé\nNoël,Café\n",
        ),
        expectedEncoding: "windows-1252",
        quote: "René",
      },
      {
        name: "Declared page.html",
        bytes: encode("euc-jp", '<html><head><meta charset="euc-jp"></head><p>山田太郎</p>'),
        expectedEncoding: "euc-jp",
        quote: "山田太郎",
      },
      {
        name: "Damaged UTF-8.txt",
        bytes: brokenUtf8,
        expectedEncoding: "utf-8",
        quote: "港口费用为一百二十万元",
      },
      {
        name: "Damaged GBK.txt",
        bytes: damagedGbk,
        expectedEncoding: "gb18030",
        quote: "第一季度港口费用为一百二十万元",
      },
    ];
    for (const item of classes) await writeSourceFile(folder, item.name, item.bytes);
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    try {
      const documents = await linkAndProcess(core, folder);
      for (const item of classes) {
        const doc = documents.find((each) => each.path.endsWith(`/${item.name}`));
        expect(doc, item.name).toBeDefined();
        if (!doc) continue;
        expect(doc.textEncoding, item.name).toBe(item.expectedEncoding);
        const bytes = await readFile(doc.path);
        if (doc.kind === "csv") {
          const viewed = extractCsv(bytes, undefined, doc.textEncoding);
          expect(quoteInUnits(viewed.units, item.quote), item.name).not.toBeNull();
        } else if (doc.kind === "html") {
          const md = htmlMarkdown(bytes, doc.textEncoding);
          const units = markdownUnits(md, { literal: true });
          expect(
            units.some((u) => findQuote(u.text, item.quote) !== null),
            item.name,
          ).toBe(true);
        } else {
          const decoded = decodeDocumentText(bytes, doc.textEncoding);
          expect(decoded, item.name).not.toBeNull();
          const units =
            doc.kind === "markdown" ? markdownUnits(decoded ?? "") : lineUnits(decoded ?? "");
          expect(
            units.some((u) => findQuote(u.text, item.quote) !== null),
            item.name,
          ).toBe(true);
        }
      }

      // A Document read before the change (`text_encoding = NULL`) opens in the viewer as before.
      const legacyBytes = encode("windows-1252", FRENCH);
      expect(decodeDocumentText(legacyBytes, null)).toBe(decodeDefaultOrder(legacyBytes));
      const legacyCsv = encode("windows-1251", "Имя;Сумма\nОльга;1200\n");
      const viewedLegacyCsv = extractCsv(legacyCsv, undefined, null);
      expect(viewedLegacyCsv.units.map((u) => u.text).join("\n")).toContain("1200");
      expect(viewedLegacyCsv.units.map((u) => u.text).join("\n")).not.toContain("Ольга");
    } finally {
      core.close();
    }
  });

  test("contentKindOf recognises every PDF in the repository (including scans whose first object exceeds 64 KB)", async () => {
    const repoRoot = resolve(__dirname, "../..");
    const pdfs: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === "node_modules" || entry.name === ".git" || entry.name === "out")
          continue;
        const full = join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.toLowerCase().endsWith(".pdf")) pdfs.push(full);
      }
    };
    walk(repoRoot);
    expect(pdfs.length).toBeGreaterThanOrEqual(109);
    const missed: string[] = [];
    for (const file of pdfs) {
      if (contentKindOf(await readFile(file)) !== "pdf") missed.push(file);
    }
    expect(missed).toEqual([]);
  });
});

/** The Passages of one Document a keyword search finds. */
async function searchedFor(core: Core, words: string, documentId: string) {
  const found = await core.searchPassages(words, { mode: "keyword" });
  return found.filter((each) => each.documentId === documentId);
}

describe("What the AI's Tools are told was not read of an odd file (#4032)", () => {
  const none = { hiddenSheets: [], rowsCut: [], sheetsNotRead: [] };

  test("one short line: characters that may be wrong, the files in it, beside a cut sheet", () => {
    expect(notReadLineOfParts({ ...none, characters: true })).toBe(
      "Some characters may be misread: the file's text encoding couldn't be told for sure.",
    );
    expect(notReadLineOfParts({ ...none, attachments: ["Ledger.xlsx"] })).toBe(
      'The file "Ledger.xlsx" attached to it wasn\'t read.',
    );
    const many = notReadLineOfParts({
      ...none,
      rowsCut: [{ sheet: "", from: 200_001 }],
      characters: true,
      embedded: Array.from({ length: 40 }, (_, index) => `Object ${index}.xlsx`),
    });
    expect(many).toContain("200,001");
    expect(many).toContain("Some characters may be misread");
    expect(many).toContain("40 files embedded in it weren't read.");
    expect(many).not.toContain("\n");
    expect(many).not.toContain("Object 1");
  });
});
