/**
 * A source saved again whose text reads the same: its results stand, nothing is asked, and the
 * check record names both versions. Anything read of it, or a picture, that differs is a change.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, test } from "vitest";
import { type Core, DATABASE_FILE } from "../../src/core";
import type { Language } from "../../src/core/language";
import { openDatabase } from "../../src/core/storage";
import { citationState, needsRecheck } from "../../src/shared/citations";
import { versionsNow } from "../../src/shared/readAlike";
import {
  addSignOff,
  citationMarksNow,
  citationSignOffBasis,
  signOffsOf,
} from "../../src/shared/signOffs";
import { buildAgentShim } from "../helpers/agents";
import { changingSources, wordOf } from "../helpers/changingSources";
import { citationOf, mindCitations } from "../helpers/citations";
import { createTempDataFolder, startCore } from "../helpers/core";
import { createSourceFolder, waitForProcessing, writeSourceFile } from "../helpers/documents";
import { unzip } from "../helpers/docx";
import { connectToFileCheck } from "../helpers/fileChecks";
import { connectToMind } from "../helpers/mindClient";
import { note, writeMind } from "../helpers/minds";
import { corePropertiesXml, docxOf, xlsxOf, xlsxPackage } from "../helpers/office";
import { buildPdf } from "../helpers/pdf";
import { gradientPng } from "../helpers/png";
import { para, pptxOf, rel, sp, txBody } from "../helpers/pptx";
import {
  escapeXml,
  paragraph,
  run,
  STYLES,
  table,
  type WordFileInput,
  wordFile,
} from "../helpers/word";

beforeAll(buildAgentShim, 60_000);

const LANGUAGES = ["en", "zh-CN"] as const satisfies readonly Language[];

const LINE = "The Kestrel lamp costs 120 euros.";
const ZH_LINE = "红隼灯的价格是120欧元。";

const drawing = (id: string) => `<w:r><w:drawing><a:blip r:embed="${id}"/></w:drawing></w:r>`;
const word = (input: Partial<WordFileInput>) => wordFile({ body: paragraph(LINE), ...input });
const footnote = (text: string) =>
  word({
    body: paragraph(`${run(LINE)}<w:r><w:footnoteReference w:id="1"/></w:r>`),
    footnotes: `<w:footnote w:id="1">${paragraph(text)}</w:footnote>`,
  });
const picture = (tint: number) =>
  word({
    body: paragraph(LINE) + paragraph(drawing("rIdP")),
    media: { rIdP: { name: "media/image1.png", data: gradientPng(16, tint) } },
  });
const swapped = (first: string, second: string) =>
  word({
    body: paragraph(LINE) + paragraph(drawing(first)) + paragraph(drawing(second)),
    media: {
      rIdA: { name: "media/image1.png", data: gradientPng(16, 0) },
      rIdB: { name: "media/image2.png", data: gradientPng(16, 90) },
    },
  });

const oldStyle = (marks: string) =>
  `${STYLES}<w:style w:type="paragraph" w:styleId="Old"><w:name w:val="Old"/><w:rPr>${marks}</w:rPr></w:style>`;

const basedOn = (style: string) =>
  `<w:style w:type="paragraph" w:styleId="Price"><w:name w:val="Price"/><w:basedOn w:val="${style}"/></w:style>`;

const cell = (at: string, value: string | number, formula?: string) =>
  typeof value === "number"
    ? `<c r="${at}">${formula ? `<f>${formula}</f>` : ""}<v>${value}</v></c>`
    : `<c r="${at}" t="inlineStr"><is><t>${escapeXml(value)}</t></is></c>`;
const sheet = (
  given: {
    lamp?: number;
    formula?: string;
    footer?: string;
    style?: string;
    parts?: string;
    format?: string;
    struck?: boolean;
  } = {},
) =>
  xlsxPackage({
    ...(given.format && {
      styles: `<numFmts count="1"><numFmt numFmtId="164" formatCode="${escapeXml(given.format)}"/></numFmts><fonts count="2"><font/><font>${given.struck ? "<strike/>" : ""}</font></fonts><cellXfs count="2"><xf/><xf numFmtId="164" fontId="1"/></cellXfs>`,
    }),
    sheets: [
      {
        name: "Prices",
        xml: `<sheetData><row r="1">${cell("A1", "Item")}${cell("B1", "Price")}</row><row r="2">${cell("A2", "Lamp")}${cell("B2", given.lamp ?? 120, given.formula).replace("<c ", `<c ${given.style ?? ""} `)}</row></sheetData>${given.footer ? `<headerFooter><oddFooter>${given.footer}</oddFooter></headerFooter>` : ""}`,
      },
    ],
    ...(given.parts && { parts: [{ name: "xl/drawings/drawing1.xml", data: given.parts }] }),
  });

const deck = (given: { date?: string; tint?: number; line?: string } = {}) =>
  pptxOf({
    slides: [
      {
        shapes: [
          sp({ ph: '<p:ph type="title"/>', body: txBody(para(given.line ?? LINE)) }),
          sp({ id: 3, ph: '<p:ph type="dt"/>', body: txBody(para(given.date ?? "3 December")) }),
          '<p:pic><p:blipFill><a:blip r:embed="rPic"/></p:blipFill></p:pic>',
        ].join(""),
        rels: rel("rPic", "image", "../media/image1.png"),
      },
    ],
    parts: [{ name: "ppt/media/image1.png", data: gradientPng(16, given.tint ?? 0) }],
  });

const pdf = (footer: string) =>
  Buffer.from(buildPdf([{ lines: [LINE, footer] }] as unknown as Parameters<typeof buildPdf>[0]));

const savedBy = (person: string, modified: string) =>
  corePropertiesXml({ creator: "Ada", modified }).replace(
    "</cp:coreProperties>",
    `<cp:lastModifiedBy>${person}</cp:lastModifiedBy></cp:coreProperties>`,
  );

/** Each file as it was and as it is saved again. */
const ALIKE: Record<string, [string | Buffer, string | Buffer]> = {
  "a date in a Word footer.docx": [wordOf([LINE], "3 December"), wordOf([LINE], "10 December")],
  "中文页脚的日期.docx": [wordOf([ZH_LINE], "12月3日"), wordOf([ZH_LINE], "12月10日")],
  "Word's own marks of a save.docx": [
    word({}),
    word({
      body: paragraph(LINE, { paraId: "1A2B3C4D" }).replace(
        "<w:r>",
        '<w:proofErr w:type="spellStart"/><w:r w:rsidR="00AA11BB"><w:lastRenderedPageBreak/>',
      ),
      settings: '<w:rsids><w:rsid w:val="00AA11BB"/></w:rsids>',
    }),
  ],
  "who saved it.docx": [
    docxOf([{ text: LINE }], { coreXml: savedBy("Ada", "2026-12-03T09:00:00Z") }),
    docxOf([{ text: LINE }], { coreXml: savedBy("Lin", "2026-12-10T09:00:00Z") }),
  ],
  "who saved it, filled in.docx": [
    docxOf([{ text: LINE }], {
      coreXml: savedBy("Ada", "2026-12-03T09:00:00Z").replace(
        "<cp:lastModifiedBy>Ada</cp:lastModifiedBy>",
        "<cp:lastModifiedBy/>",
      ),
    }),
    docxOf([{ text: LINE }], { coreXml: savedBy("Lin", "2026-12-10T09:00:00Z") }),
  ],
  "who saved it, left out before.docx": [
    docxOf([{ text: LINE }], { coreXml: corePropertiesXml({ creator: "Ada" }) }),
    docxOf([{ text: LINE }], { coreXml: savedBy("Lin", "2026-12-10T09:00:00Z") }),
  ],
  "a sheet's footer and a cell's look.xlsx": [
    sheet({ footer: "3 December" }),
    sheet({ footer: "10 December", style: 's="0"' }),
  ],
  "a slide's date.pptx": [deck(), deck({ date: "10 December" })],
};

const CHANGED: Record<string, [string | Buffer, string | Buffer]> = {
  "a word.docx": [wordOf([LINE, "Ask at the pier."]), wordOf([LINE, "Ask at the port."])],
  "一个字.docx": [wordOf([ZH_LINE, "请到码头询问。"]), wordOf([ZH_LINE, "请到港口询问。"])],
  "a footnote.docx": [footnote("Without tax."), footnote("With tax.")],
  "a comment.docx": [
    docxOf([{ text: LINE, comment: { text: "Agreed" } }]),
    docxOf([{ text: LINE, comment: { text: "Not agreed" } }]),
  ],
  "words struck out.docx": [word({}), word({ body: paragraph(run(LINE, { strike: true })) })],
  "a table's row moved.docx": [
    word({
      body: table([
        ["Lamp", "120"],
        ["Rope", "45"],
      ]),
    }),
    word({
      body: table([
        ["Rope", "45"],
        ["Lamp", "120"],
      ]),
    }),
  ],
  "a picture.docx": [picture(0), picture(90)],
  "two pictures changing places.docx": [swapped("rIdA", "rIdB"), swapped("rIdB", "rIdA")],
  "a header's scale.docx": [
    docxOf([{ text: LINE }], { header: "In £'000" }),
    docxOf([{ text: LINE }], { header: "In £m" }),
  ],
  "a cell.xlsx": [sheet(), sheet({ lamp: 118 })],
  "a formula with the same result.xlsx": [sheet({ formula: "100+20" }), sheet({ formula: "60*2" })],
  "元到万元.xlsx": [
    sheet({ style: 's="1"', format: '0"元"' }),
    sheet({ style: 's="1"', format: '0"万元"' }),
  ],
  "a price struck out.xlsx": [
    sheet({ style: 's="1"', format: "0" }),
    sheet({ style: 's="1"', format: "0", struck: true }),
  ],
  "a price struck out by its style.docx": [
    word({ body: paragraph(LINE, { style: "Old" }), styles: oldStyle("") }),
    word({ body: paragraph(LINE, { style: "Old" }), styles: oldStyle("<w:strike/>") }),
  ],
  "a price struck out by the style its own is based on.docx": [
    word({
      body: paragraph(LINE, { style: "Price" }),
      styles: `${oldStyle("<w:strike/>")}${basedOn("Normal")}`,
    }),
    word({
      body: paragraph(LINE, { style: "Price" }),
      styles: `${oldStyle("<w:strike/>")}${basedOn("Old")}`,
    }),
  ],
  "who wrote it.docx": [
    docxOf([{ text: LINE }], { coreXml: corePropertiesXml({ creator: "Ada" }) }),
    docxOf([{ text: LINE }], { coreXml: corePropertiesXml({ creator: "Lin" }) }),
  ],
  "a drawing on a sheet.xlsx": [sheet({ parts: "<a/>" }), sheet({ parts: "<b/>" })],
  "a sheet added.xlsx": [
    xlsxOf([{ name: "A", rows: [["Lamp", 120]] }]),
    xlsxOf([
      { name: "A", rows: [["Lamp", 120]] },
      { name: "B", rows: [["Rope", 45]] },
    ]),
  ],
  "a slide's picture.pptx": [deck(), deck({ tint: 90 })],
  "a slide's words.pptx": [deck(), deck({ line: "The Kestrel lamp costs 118 euros." })],
  "a line.md": [`# Prices\n\n${LINE}\n`, "# Prices\n\nThe Kestrel lamp costs 118 euros.\n"],
};

async function savedOver(files: Record<string, [string | Buffer, string | Buffer]>) {
  const core: Core = startCore(await createTempDataFolder());
  const directory = await createSourceFolder();
  const write = async (at: 0 | 1) => {
    for (const [name, versions] of Object.entries(files))
      await writeSourceFile(directory, name, versions[at]);
  };
  const read = async () => {
    await core.reconcileDocuments();
    const documents = await core.listDocuments();
    await waitForProcessing(
      core,
      documents.map(({ id }) => id),
    );
    return new Map(
      (await core.listDocuments()).map((each) => [each.path.split(/[\\/]/).at(-1), each]),
    );
  };
  await write(0);
  await core.addLinkedFolder(directory);
  const before = await read();
  await write(1);
  const after = await read();
  return Object.keys(files).map((name) => {
    const [was, now] = [before.get(name), after.get(name)];
    if (was?.status !== "ready" || now?.status !== "ready" || was.contentHash === now.contentHash)
      throw new Error(`${name} wasn't read twice.`);
    return [name, now.readAlike?.includes(was.contentHash) ?? false];
  });
}

test("only what reads the same, pictures included, is taken for the same", async () => {
  const [alike, changed] = await Promise.all([savedOver(ALIKE), savedOver(CHANGED)]);
  expect(alike).toEqual(Object.keys(ALIKE).map((name) => [name, true]));
  expect(changed).toEqual(Object.keys(CHANGED).map((name) => [name, false]));
}, 60_000);

test("a PDF is never taken for the same: its drawings can't be compared", async () => {
  expect(
    await savedOver({
      "Prices.pdf": [
        pdf("3 December"),
        Buffer.concat([pdf("3 December"), Buffer.from("\n%saved again\n")]),
      ],
    }),
  ).toEqual([["Prices.pdf", false]]);
});

test("an app that reads its files anew keeps what it knew read the same", async () => {
  const dataDir = await createTempDataFolder();
  const directory = await createSourceFolder();
  const read = async (core: Core) => {
    await core.reconcileDocuments();
    const [first] = await core.listDocuments();
    await waitForProcessing(core, first ? [first.id] : []);
    const [now] = await core.listDocuments();
    if (now?.status !== "ready") throw new Error("Not read.");
    return now;
  };
  const core = startCore(dataDir);
  await writeSourceFile(directory, "Prices.docx", wordOf([LINE], "3 December"));
  await core.addLinkedFolder(directory);
  const { contentHash } = await read(core);
  await writeSourceFile(directory, "Prices.docx", wordOf([LINE], "10 December"));
  expect((await read(core)).readAlike).toEqual([contentHash]);
  core.close();
  const database = openDatabase(join(dataDir, DATABASE_FILE));
  database.run("UPDATE documents SET processing_version = 5");
  database.run("UPDATE text_fingerprints SET read_digest = 'as an older app read it'");
  database.close();
  const later = startCore(dataDir);
  expect((await read(later)).readAlike).toEqual([contentHash]);
});

const SHOP = {
  en: {
    lamp: LINE,
    opening: "The shop opens at 9 on Sundays.",
    dates: ["3 December", "10 December", "17 December"],
    says: "the file reads the same now",
  },
  "zh-CN": {
    lamp: ZH_LINE,
    opening: "商店周日9点开门。",
    dates: ["12月3日", "12月10日", "12月17日"],
    says: "文件现在的版本内容相同",
  },
} as const;

describe.each(LANGUAGES)(
  "Results on a price list saved again with a new date below (%s)",
  (language) => {
    const { lamp, opening, dates, says } = SHOP[language];

    test("stand and ask nothing, until a price changes", async () => {
      const folder = await changingSources({ "Prices.docx": wordOf([lamp], dates[0]) });
      const { core, save, shown, press, file, document } = folder;
      await core.updateSettings({ user: { language } });
      await save("Report.docx", wordOf([lamp, opening]));
      await press(await file("Report.docx"));
      const first = (await document("Prices.docx")).contentHash;
      for (const date of dates.slice(1)) await save("Prices.docx", wordOf([lamp], date));

      const { row, results } = await shown("Report.docx");
      expect(results).toEqual({ [lamp]: "supported", [opening]: "unsupported" });
      expect(row).toMatchObject({ kind: "checked", look: 1 });
      expect(row?.outdated).toBeUndefined();
      const { targetId } = await connectToFileCheck(core, (await file("Report.docx")).documentId);
      expect(await core.documentsAddedSinceChecks(targetId)).toEqual([]);
      expect(await press(await file("Report.docx"))).toEqual([]);

      const now = (await document("Prices.docx")).contentHash;
      const record = await core.saveCheckRecord(targetId);
      if (record.status !== "saved") throw new Error(JSON.stringify(record));
      const csv = readFileSync(
        join(record.file.folder ?? "", record.file.name.replace(/\.pdf$/, ".csv")),
        "utf8",
      );
      expect(csv).toContain(first);
      expect(csv).toMatch(new RegExp(`${says}.*${now}`));

      await save("Prices.docx", wordOf([lamp.replace("120", "118")], dates[2]));
      expect((await shown("Report.docx")).row).toMatchObject({ look: 1, outdated: 1 });
      expect(await press(await file("Report.docx"))).toEqual([lamp]);
    });

    test("a person's check of a Citation of its author changes with the file, in the record and in Word", async () => {
      const { core, folderId, save, document } = await changingSources({
        "Prices.docx": wordOf([lamp], dates[0]),
      });
      const prices = await document("Prices.docx");
      const mind = await core.createMind({ title: "Offer", folderId });
      const client = await connectToMind(core, mind.id);
      const id = randomUUID();
      const citation = await citationOf(core, prices, lamp);
      const location = { kind: "properties", property: "author", value: "Ada" };
      citation.attrs = { ...citation.attrs, id, location: JSON.stringify(location) };
      const sentence = note(lamp);
      writeMind(client, [{ ...sentence, content: [...(sentence.content ?? []), citation] }]);
      await client.settled();
      const [cited] = mindCitations(client);
      if (!cited) throw new Error("Not cited.");
      addSignOff(client.doc, {
        id: randomUUID(),
        target: { kind: "citation", id },
        at: "2026-12-21T09:00:00.000Z",
        contentHash: citationSignOffBasis(`${lamp}\uFFFC`, cited),
        deletedAt: null,
        name: "Ada",
        personId: "p1",
        versions: { [prices.id]: prices.contentHash },
      });
      await client.settled();
      const changed = async () => {
        const record = await core.saveCheckRecord(mind.id);
        if (record.status !== "saved") throw new Error(JSON.stringify(record));
        const csv = join(record.file.folder ?? "", record.file.name.replace(/\.pdf$/, ".csv"));
        const word = await core.saveMindExport(mind.id, { format: "docx" });
        if (word.status !== "saved") throw new Error(JSON.stringify(word));
        const parts = unzip(readFileSync(join(word.file.folder ?? "", word.file.name)));
        const footnotes = parts.get("word/footnotes.xml")?.toString("utf8") ?? "";
        return [
          readFileSync(csv, "utf8").includes("changed since"),
          footnotes.includes("Checked by Ada before it changed"),
        ];
      };
      expect(await changed()).toEqual([false, false]);
      await save("Prices.docx", wordOf([lamp], dates[1]));
      expect(await changed()).toEqual([true, true]);
    });

    test("a Citation of it in a Note, and a person's check of it, need no look", async () => {
      const { core, folderId, save, document } = await changingSources({
        "Prices.docx": wordOf([lamp], dates[0]),
      });
      const prices = await document("Prices.docx");
      const mind = await core.createMind({ title: "Offer", folderId });
      const client = await connectToMind(core, mind.id);
      const citation = await citationOf(core, prices, lamp);
      const id = randomUUID();
      citation.attrs = { ...citation.attrs, id };
      const sentence = note(lamp);
      writeMind(client, [{ ...sentence, content: [...(sentence.content ?? []), citation] }]);
      await client.settled();
      const [cited] = mindCitations(client);
      if (!cited) throw new Error("Not cited.");
      addSignOff(client.doc, {
        id: randomUUID(),
        target: { kind: "citation", id },
        at: "2026-12-21T09:00:00.000Z",
        contentHash: citationSignOffBasis(`${lamp}\uFFFC`, cited),
        deletedAt: null,
        name: "Ada",
        personId: "p1",
        versions: { [prices.id]: prices.contentHash },
      });
      await client.settled();
      const marked = async () =>
        citationMarksNow(
          signOffsOf(client.doc),
          id,
          [`${lamp}\uFFFC`],
          cited,
          versionsNow(await core.listDocuments()),
          "p1",
        ).map(({ state }) => state);
      const looks = async () => {
        const documents = await core.listDocuments();
        const recheck = await core.recheckCitation({
          ...cited,
          documentId: prices.id,
          quote: lamp,
          mindId: mind.id,
        });
        return needsRecheck(citationState(cited, documents), cited, recheck);
      };
      expect([await marked(), await looks()]).toEqual([["checked"], false]);
      await save("Prices.docx", wordOf([lamp], dates[1]));
      expect([await marked(), await looks()]).toEqual([["checked"], false]);
      await save("Prices.docx", wordOf([lamp.replace("120", "118")], dates[1]));
      expect([await marked(), await looks()]).toEqual([["changed"], true]);
    });
  },
);
