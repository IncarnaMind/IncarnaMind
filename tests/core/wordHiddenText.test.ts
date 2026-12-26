/**
 * The text a Word file hides (#5198): its page doesn't show it, so nothing the app reads the file
 * for holds it, and the app says that it is there.
 */
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
  type CitationRecheck,
  type Core,
  DATABASE_FILE,
  type Document,
  type RecheckResult,
} from "../../src/core";
import { METADATA_VERSION } from "../../src/core/documents/metadataVersion";
import { PROCESSING_VERSION } from "../../src/core/documents/processing";
import { openDatabase } from "../../src/core/storage";
import { citationNode } from "../../src/shared/blockJson";
import { translate } from "../../src/shared/i18n";
import { unreadFileText, unreadOfParts, unreadPartsText } from "../../src/shared/unreadFiles";
import { createTempDataFolder, queryDatabase, startCore } from "../helpers/core";
import {
  addAndProcess,
  createSourceFolder,
  waitForProcessing,
  writeSourceFile,
} from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { readMind, writeMind } from "../helpers/minds";
import { escapeXml, paragraph, run, STYLES, table, wordFile } from "../helpers/word";

const HIDDEN_STYLES = `${STYLES}<w:style w:type="paragraph" w:styleId="Remark"><w:name w:val="Remark"/><w:basedOn w:val="Normal"/><w:rPr><w:vanish/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="RemarkNext"><w:name w:val="Remark next"/><w:basedOn w:val="Remark"/></w:style><w:style w:type="character" w:styleId="Aside"><w:name w:val="Aside"/><w:rPr><w:vanish/></w:rPr></w:style>`;

const runWith = (properties: string, text: string) =>
  `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r>`;
const hidden = (text: string) => runWith("<w:vanish/>", text);

const LANGUAGES = [
  {
    language: "en" as const,
    heading: ["Harbour tariff", " (third draft)"],
    price: ["A berth costs ", "4,900 euros last year and ", "4,200 euros a day."],
    offer: "Offer them 3,800 euros at most.",
    next: "Never mention the northern pier.",
    aside: ["Berths are let by the day", " or, for friends, by the hour", "."],
    twice: "The harbour office opens at seven.",
    direct: "Tolls are paid on arrival.",
    row: ["Winter", "3,100", " 2,700"],
    piers: "Piers",
    tolls: "Tolls",
    line: "hidden text wasn’t read",
  },
  {
    language: "zh-CN" as const,
    heading: ["港口收费标准", "（第三稿）"],
    price: ["一个泊位", "去年为4900欧元，今年", "每天4200欧元。"],
    offer: "最多给他们3800欧元。",
    next: "不要提起北边的码头。",
    aside: ["泊位按天出租", "，熟人可按小时出租", "。"],
    twice: "港务处早上七点开门。",
    direct: "过路费在到达时支付。",
    row: ["冬季", "3100", " 2700"],
    piers: "码头",
    tolls: "过路费",
    line: "隐藏文字未读取",
  },
];
type Words = (typeof LANGUAGES)[number];

const tariff = (words: Words) => {
  const [heading, draft] = words.heading as [string, string];
  const [berth, earlier, price] = words.price as [string, string, string];
  const [let_, friends, stop] = words.aside as [string, string, string];
  const [season, cost, low] = words.row as [string, string, string];
  return {
    shown: [heading, berth + price, let_ + stop, words.twice, words.direct, cost],
    unseen: [draft, earlier, words.offer, words.next, friends, low].map((each) => each.trim()),
    file: wordFile({
      styles: HIDDEN_STYLES,
      body: [
        paragraph(run(heading) + hidden(draft), { style: "Heading1" }),
        paragraph(run(berth) + hidden(earlier) + run(price)),
        paragraph(words.offer, { style: "Remark" }),
        paragraph(words.next, { style: "RemarkNext" }),
        paragraph(run(let_) + runWith('<w:rStyle w:val="Aside"/>', friends) + run(stop)),
        // Hidden by both its paragraph's style and its own, it shows (ECMA-376 §17.7.3).
        paragraph(runWith('<w:rStyle w:val="Aside"/>', words.twice), { style: "Remark" }),
        paragraph(runWith('<w:vanish w:val="0"/>', words.direct), { style: "Remark" }),
        table([[season, run(cost) + hidden(low)]]),
      ].join(""),
    }),
  };
};

const open: Core[] = [];
const opened = (dataDir: string) => {
  const core = startCore(dataDir);
  open.push(core);
  return core;
};
afterEach(() => {
  for (const core of open.splice(0)) core.close();
});

const textOf = async (core: Core, id: string) =>
  (await core.readDocumentText(id)).pages.map(({ text }) => text).join("\n");

const withDatabase = (dataDir: string, use: (db: ReturnType<typeof openDatabase>) => void) => {
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  try {
    use(db);
  } finally {
    db.close();
  }
};

/** Leaves a Word file as the version before this one read it: `was` where it now reads `now`. */
const asReadBefore = (dataDir: string, { id }: Document, now = "", was = "") =>
  withDatabase(dataDir, (db) => {
    for (const each of ["document_pages", "passages"])
      db.run(`UPDATE ${each} SET text = replace(text, ?, ?) WHERE document_id = ?`, [now, was, id]);
    db.run(
      `UPDATE documents SET processing_version = 44, metadata_version = 6, unread_parts = NULL
       WHERE id = ?`,
      [id],
    );
  });

const versionOf = (dataDir: string, { id }: Document) =>
  queryDatabase<{ processing_version: number; metadata_version: number }>(
    dataDir,
    "SELECT processing_version, metadata_version FROM documents WHERE id = ?",
    [id],
  )[0];

const checked = (result: RecheckResult): CitationRecheck => {
  if ("keptInside" in result) throw new Error("Kept inside.");
  return result;
};

describe.each(LANGUAGES)("a Word file with hidden text, $language", (words) => {
  const t = (...args: Parameters<typeof translate> extends [unknown, ...infer R] ? R : never) =>
    translate(words.language, ...args);

  // protects=the words a Word file hides, by themselves or by a style, are in nothing the app reads the file for, and the file says that hidden text wasn't read; fails_when=a hidden word is in its text, its outline or what a window is given of it, a word that shows is left out, or nothing says that the file hides text
  test("its hidden words are in nothing read, and it says so", async () => {
    const { shown, unseen, file } = tariff(words);
    const core = opened(await createTempDataFolder());
    const path = await writeSourceFile(await createSourceFolder(), "Tariff.docx", file);
    const [document] = await addAndProcess(core, [path]);
    if (!document) throw new Error("Not added.");
    const text = await textOf(core, document.id);
    for (const each of shown) expect(text).toContain(each);
    const given = JSON.stringify([
      await core.readDocumentText(document.id),
      await core.listDocuments(),
    ]);
    for (const each of unseen) expect(given).not.toContain(each);
    if (!document.unreadParts) throw new Error("Nothing says it hides text.");
    expect(unreadPartsText(document.unreadParts, t)).toBe(words.line);
    expect(unreadOfParts(document.unreadParts)).toBe(true);
  });

  // protects=a Word file whose hidden run holds no words is read whole, with nothing said of it; fails_when=every Word file with an empty hidden run is among those not read whole
  test("an empty hidden run is nothing to say", async () => {
    const core = opened(await createTempDataFolder());
    const path = await writeSourceFile(
      await createSourceFolder(),
      "Tariff.docx",
      wordFile({ body: paragraph(run(words.direct) + hidden("  ")) }),
    );
    const [document] = await addAndProcess(core, [path]);
    expect(document?.unreadParts).toBeNull();
  });

  // protects=after an update only the Word files that hide words are read again, and a Citation that rests on hidden words says that they are hidden while one of the words that show is still found; fails_when=every Word file is read again, hidden words stay in the Library, the Citation says its words aren't in the file, or its quote is cut down to those that show
  test("read by an earlier version, only it is read again, and its Citations are told", async () => {
    const { unseen, file } = tariff(words);
    const [berth, earlier, price] = words.price as [string, string, string];
    const dataDir = await createTempDataFolder();
    const files = await createSourceFolder();
    const first = opened(dataDir);
    const [hiding, plain, whole] = await addAndProcess(first, [
      await writeSourceFile(files, "Tariff.docx", file),
      await writeSourceFile(files, "Plain.docx", wordFile({ body: paragraph(words.direct) })),
      await writeSourceFile(
        files,
        "Remarks.docx",
        wordFile({ body: paragraph(run(words.offer) + hidden(words.next)) }),
      ),
    ]);
    if (!hiding || !plain || !whole) throw new Error("Not added.");
    first.close();
    asReadBefore(dataDir, hiding, berth + price, berth + earlier + price);
    asReadBefore(dataDir, plain);
    asReadBefore(dataDir, whole);
    // Cited as the earlier version reads it, before this one looks at its files.
    withDatabase(dataDir, (db) =>
      db.run("UPDATE documents SET processing_version = ?, metadata_version = ?", [
        BigInt(PROCESSING_VERSION),
        BigInt(METADATA_VERSION),
      ]),
    );

    const second = opened(dataDir);
    const [unit] = (await second.readDocumentText(hiding.id)).pages;
    if (!unit) throw new Error("No text.");
    const cited = {
      mindId: null,
      documentId: hiding.id,
      contentHash: hiding.contentHash,
      pageFrom: unit.page,
      pageTo: unit.page,
    };
    const resting = checked(
      await second.recheckCitation({ ...cited, quote: berth + earlier + price }),
    );
    expect(resting.check).toBe("found");
    const mind = await second.createMind({ title: "Berths" });
    const client = await connectToMind(second, mind.id);
    writeMind(client, [
      {
        type: "paragraph",
        content: [
          { type: "text", text: berth + price },
          citationNode({
            documentId: hiding.id,
            documentName: hiding.name,
            pageFrom: unit.page,
            pageTo: unit.page,
            quote: berth + earlier + price,
            check: "found",
            checkReason: null,
            location: resting.location ?? null,
            contentHash: hiding.contentHash,
            passageId: "earlier",
          }),
        ],
      },
    ]);
    await client.settled();
    second.close();
    withDatabase(dataDir, (db) =>
      db.run("UPDATE documents SET processing_version = 44, metadata_version = 6"),
    );

    const third = opened(dataDir);
    await expect
      .poll(() => [hiding, plain, whole].map((each) => versionOf(dataDir, each)), {
        timeout: 20_000,
      })
      .toEqual([
        { processing_version: PROCESSING_VERSION, metadata_version: METADATA_VERSION },
        { processing_version: PROCESSING_VERSION, metadata_version: METADATA_VERSION },
        { processing_version: PROCESSING_VERSION, metadata_version: METADATA_VERSION },
      ]);
    await waitForProcessing(third, [hiding.id, whole.id]);
    const text = await textOf(third, hiding.id);
    for (const each of unseen) expect(text).not.toContain(each);
    expect(await textOf(third, whole.id)).toBe(words.offer);
    expect(
      checked(await third.recheckCitation({ ...cited, quote: berth + earlier + price })),
    ).toMatchObject({ check: "cant-check", checkReason: "hidden-text" });
    expect(checked(await third.recheckCitation({ ...cited, quote: words.offer }))).toMatchObject({
      check: "cant-check",
      checkReason: "hidden-text",
    });
    expect(checked(await third.recheckCitation({ ...cited, quote: price }))).toMatchObject({
      check: "found",
    });
    expect(JSON.stringify(readMind(await connectToMind(third, mind.id)))).toContain(earlier);
  });

  // protects=a Citation of a Word file that shows no words at all says that its words are hidden; fails_when=it says that the file has no text
  test("a file with nothing but hidden words says that they are hidden", async () => {
    const core = opened(await createTempDataFolder());
    const path = await writeSourceFile(
      await createSourceFolder(),
      "Remarks.docx",
      wordFile({ body: paragraph(hidden(words.offer)) }),
    );
    const [document] = await addAndProcess(core, [path]);
    if (!document) throw new Error("Not added.");
    expect(document.status).toBe("no-text");
    expect(
      checked(
        await core.recheckCitation({
          mindId: null,
          documentId: document.id,
          contentHash: document.contentHash,
          pageFrom: 1,
          pageTo: 1,
          quote: words.offer,
        }),
      ),
    ).toMatchObject({ check: "cant-check", checkReason: "hidden-text" });
    const [unread] = await core.listUnreadFiles({
      folderIds: [],
      tagIds: [],
      documentIds: [document.id],
    });
    expect(unread && unreadFileText(unread, t)).toContain(words.line);
  });

  // protects=a sentence a Word file shows, cited in the wrong section, isn't said to be hidden for the hidden words beside it (#5198); fails_when=the Citation's reason is hidden text
  test("a shown sentence beside hidden words isn't called hidden", async () => {
    const core = opened(await createTempDataFolder());
    const path = await writeSourceFile(
      await createSourceFolder(),
      "Sections.docx",
      wordFile({
        body: [
          paragraph(words.piers, { style: "Heading1" }),
          paragraph(run(words.twice) + hidden(words.offer)),
          paragraph(words.tolls, { style: "Heading1" }),
          paragraph(words.direct),
        ].join(""),
      }),
    );
    const [document] = await addAndProcess(core, [path]);
    if (!document) throw new Error("Not added.");
    const recheck = async (quote: string) =>
      checked(
        await core.recheckCitation({
          mindId: null,
          documentId: document.id,
          contentHash: document.contentHash,
          pageFrom: 2,
          pageTo: 2,
          quote,
        }),
      );
    expect(await recheck(words.twice)).toMatchObject({
      check: "not-found",
      checkReason: "quote-not-on-pages",
    });
    expect(await recheck(words.twice + words.offer)).toMatchObject({ checkReason: "hidden-text" });
  });
});
