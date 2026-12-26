/**
 * A Library whose files a newer reader reads again (#5198): the same bytes, read into other words.
 * What the User made of the earlier reading, its Citations, highlights and marks, keeps its place.
 */
import { cpSync } from "node:fs";
import { rm, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { type Core, DATABASE_FILE, type Document } from "../../src/core";
import { PROCESSING_VERSION } from "../../src/core/documents/processing";
import { openDatabase } from "../../src/core/storage";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { claimCheckShown } from "../../src/shared/claimChecks";
import { versionsNow } from "../../src/shared/readAlike";
import { startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { checkedResult, citationOf } from "../helpers/citations";
import { createTempDataFolder, queryDatabase, startCore } from "../helpers/core";
import {
  addAndProcess,
  createSourceFolder,
  waitForProcessing,
  writeSourceFile,
} from "../helpers/documents";
import { createControlledEmbedder, turnOnEmbeddings } from "../helpers/embedding";
import { connectToMind } from "../helpers/mindClient";
import { note, readMind, writeMind } from "../helpers/minds";
import { xlsxPackage } from "../helpers/office";
import { called, citeOf, mindIdOf, runner } from "../helpers/ownRunShared";
import { buildPdf } from "../helpers/pdf";
import { paragraph, wordFile } from "../helpers/word";

const EARLIER_VERSION = 42;

const cell = (ref: string, value: string | number) =>
  typeof value === "number"
    ? `<c r="${ref}" s="1"><v>${value}</v></c>`
    : `<c r="${ref}" t="inlineStr"><is><t>${value}</t></is></c>`;

/** A sheet of rows whose numbers are times, shown as hours and minutes. */
const timetable = (sheet: string, rows: readonly (readonly (string | number)[])[]) =>
  xlsxPackage({
    sheets: [
      {
        name: sheet,
        xml: `<sheetData>${rows
          .map(
            (cells, row) =>
              `<row r="${row + 1}">${cells.map((value, column) => cell(`${"ABC"[column]}${row + 1}`, value)).join("")}</row>`,
          )
          .join("")}</sheetData>`,
      },
    ],
    styles: `<cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="20" applyNumberFormat="1"/></cellXfs>`,
  });

const time = (hours: number, minutes: number) => (hours * 60 + minutes) / 1440;

const TIMETABLES = [
  {
    language: "English",
    name: "Ferries.xlsx",
    sheet: "Ferries",
    rows: [
      ["Ferry", "Leaves", "Crew"],
      ["Northern Star", time(14, 3), "Six deckhands"],
      ["Southern Cross", time(9, 41), "Four deckhands"],
    ],
    row: "Northern Star",
    other: "Southern Cross",
    crew: "Four deckhands",
    sentences: ["The Northern Star leaves at 14:03.", "The Southern Cross has four deckhands."],
  },
  {
    language: "Chinese",
    name: "渡轮时刻表.xlsx",
    sheet: "渡轮",
    rows: [
      ["渡轮", "开船时间", "船员"],
      ["北极星号", time(14, 3), "六名水手"],
      ["南十字号", time(9, 41), "四名水手"],
    ],
    row: "北极星号",
    other: "南十字号",
    crew: "四名水手",
    sentences: ["北极星号 14:03 开船。", "南十字号有四名水手。"],
  },
] as const;

const open: Core[] = [];
const opened = (core: Core) => {
  open.push(core);
  return core;
};
afterEach(() => {
  for (const core of open.splice(0)) core.close();
});

/** Leaves a Document as an earlier version of the app read it: the text `words` give for now's. */
function asReadBefore(
  dataDir: string,
  document: Document,
  words: Readonly<Record<string, string>>,
  added: { page: number; line: string }[] = [],
): void {
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  const before = (text: string) =>
    Object.entries(words).reduce((read, [now, was]) => read.replaceAll(now, was), text);
  try {
    for (const { page, text, anchors } of db.all<{
      page: number;
      text: string;
      anchors: string | null;
    }>("SELECT page, text, anchors FROM document_pages WHERE document_id = ?", [document.id])) {
      const line = added.find((each) => each.page === page)?.line;
      const moved = (JSON.parse(anchors ?? "null") as { start: number; end: number }[] | null)?.map(
        (anchor) => ({
          ...anchor,
          start: before(text.slice(0, anchor.start)).length,
          end: before(text.slice(0, anchor.end)).length,
        }),
      );
      db.run("UPDATE document_pages SET text = ?, anchors = ? WHERE document_id = ? AND page = ?", [
        line ? `${before(text)}\n${line}` : before(text),
        moved ? JSON.stringify(moved) : null,
        document.id,
        BigInt(page),
      ]);
    }
    for (const { id, text, page_to } of db.all<{ id: string; text: string; page_to: number }>(
      "SELECT id, text, page_to FROM passages WHERE document_id = ?",
      [document.id],
    )) {
      const line = added.find((each) => each.page === page_to)?.line;
      db.run("UPDATE passages SET text = ? WHERE id = ?", [
        line ? `${before(text)}\n${line}` : before(text),
        id,
      ]);
    }
    db.run("UPDATE documents SET processing_version = ? WHERE id = ?", [
      BigInt(EARLIER_VERSION),
      document.id,
    ]);
  } finally {
    db.close();
  }
}

const versionOf = (dataDir: string, { id }: Document) =>
  queryDatabase<{ processing_version: number }>(
    dataDir,
    "SELECT processing_version FROM documents WHERE id = ?",
    [id],
  )[0]?.processing_version;

/** Keeps a Library from being read again while a test cites the earlier reading. */
function readAgainFrom(dataDir: string, { id }: Document, version: number): void {
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  db.run("UPDATE documents SET processing_version = ? WHERE id = ?", [BigInt(version), id]);
  db.close();
}

const WAS = { "14:03": "1899-12-30 14:03:00", "9:41": "1899-12-30 09:41:00" };

describe.each(TIMETABLES)("a workbook read again, $language", (made) => {
  const file = async () =>
    writeSourceFile(await createSourceFolder(), made.name, timetable(made.sheet, made.rows));

  // protects=a Citation and a highlight of a cell whose words read otherwise once its file is read again keep the cell and take its new words; fails_when=the Citation says its words aren't there, or the highlight is lost
  test("a Citation and a highlight keep their cell and read as it does now", async () => {
    const dataDir = await createTempDataFolder();
    const first = opened(startCore(dataDir));
    const [document] = (await addAndProcess(first, [await file()])) as [Document];
    first.close();
    asReadBefore(dataDir, document, WAS);
    readAgainFrom(dataDir, document, PROCESSING_VERSION);

    const quote = `${made.row}\t1899-12-30 14:03:00`;
    const second = opened(startCore(dataDir));
    const cited = (await citationOf(second, document, quote)).attrs as {
      quote: string;
      pageFrom: number;
      pageTo: number;
      location: never;
    };
    expect(cited.quote).toContain("1899-12-30 14:03:00");
    const mind = await second.createMind({ title: "Ferries" });
    const client = await connectToMind(second, mind.id);
    writeMind(client, [
      {
        type: "paragraph",
        content: [
          { type: "text", text: made.sentences[0] },
          await citationOf(second, document, quote),
        ],
      },
    ]);
    await client.settled();
    const highlight = await second.createAnnotation({
      documentId: document.id,
      parts: [{ unit: null, text: quote }],
      colour: "yellow",
    });
    second.close();
    readAgainFrom(dataDir, document, EARLIER_VERSION);

    const third = opened(startCore(dataDir));
    await waitForProcessing(third, [document.id]);
    const recheck = checkedResult(
      await third.recheckCitation({
        documentId: document.id,
        quote: cited.quote,
        pageFrom: cited.pageFrom,
        pageTo: cited.pageTo,
        location: cited.location,
        mindId: mind.id,
      }),
    );
    expect(recheck.check).toBe("found");
    const now = (await third.listDocuments()).find(({ id }) => id === document.id);
    expect(now?.restated).toEqual([
      expect.objectContaining({
        quote: cited.quote,
        now: expect.objectContaining({ quote: `${made.row} 14:03` }),
      }),
    ]);
    const [kept] = await third.listAnnotations(document.id);
    expect(kept).toMatchObject({ id: highlight.id, check: "found" });
    expect(kept?.quote).toContain("14:03");
    expect(kept?.quote).not.toContain("1899");
  });

  // protects=a mark holds while the words it rests on read the same, and asks for a new check where they read otherwise; fails_when=every mark on the file falls, or one on changed words still shows Supported
  test("the mark on changed words may be out of date, the other stays", async () => {
    const [leaves, crew] = made.sentences;
    const words: Record<string, string> = { [leaves]: made.row, [crew]: made.other };
    const own = runner(async (agent, request) => {
      const mindId = mindIdOf(request);
      const { given } = await called(agent, "check_mind_yourself", { mindId });
      const results = (given.sentences ?? []).map(({ n, text, passages }) => ({
        n,
        verdict: "supported",
        cites: (given.passages ?? [])
          .filter(({ ref }) => passages?.includes(ref))
          .flatMap((passage) => citeOf(passage.text, words[text] ?? "") ?? [])
          .slice(0, 1),
      }));
      const reported = await called(agent, "report_check", { mindId, task: given.task, results });
      if (reported.refused) throw new Error(reported.text);
      return { kind: "finished", reply: "" };
    });
    const started = await startAgentsCore(
      checkingModel({}, []),
      { ownAi: own.adapter },
      { modelSetUp: false },
    );
    const { dataDir } = started;
    const first = opened(started.core);
    const [document] = (await addAndProcess(first, [await file()])) as [Document];
    const harbour = await first.createLibraryGroup({ name: "Harbour", description: "The port." });
    await first.assignDocumentGroup(document.id, harbour.id);
    await first.setAgentsEnabled(true);
    await first.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [harbour.id],
      propose: false,
    });
    const mind = await first.createMind({ title: "Ferries", folderId: harbour.id });
    first.close();
    asReadBefore(dataDir, document, WAS);
    readAgainFrom(dataDir, document, PROCESSING_VERSION);

    const second = opened(
      (
        await startAgentsCore(
          checkingModel({}, []),
          { ownAi: own.adapter },
          { modelSetUp: false, dataDir },
        )
      ).core,
    );
    const states = async (core: Core) => {
      const client = await connectToMind(core, mind.id);
      const versions = versionsNow(await core.listDocuments());
      return claimSpans(readMind(client), null).map(({ sentence, check }) => {
        const shown = claimCheckShown(check, {
          footing: "not-yet-known",
          text: sentence.text,
          versions,
          folderId: harbour.id,
          scope: null,
        });
        return [sentence.text, shown.state, "why" in shown ? shown.why : null];
      });
    };
    const client = await connectToMind(second, mind.id);
    writeMind(client, [note(leaves), note(crew)]);
    await client.settled();
    const ended = new Promise((resolve) => second.on("agents.ownCheck", resolve));
    await second.checkItem({ item: { kind: "note", mindId: mind.id } });
    await ended;
    await client.settled();
    expect(await states(second)).toEqual([
      [leaves, "supported", null],
      [crew, "supported", null],
    ]);
    const passagesBefore = queryDatabase<{ id: string }>(
      dataDir,
      "SELECT id FROM passages WHERE document_id = ? AND deleted_at IS NULL",
      [document.id],
    );
    second.close();
    // Only the first ferry's time reads otherwise now.
    readAgainFrom(dataDir, document, EARLIER_VERSION);
    asReadBefore(dataDir, document, { "1899-12-30 09:41:00": "9:41" });

    const third = opened(startCore(dataDir));
    await waitForProcessing(third, [document.id]);
    expect(await states(third)).toEqual([
      [leaves, "needs-recheck", "new-version"],
      [crew, "supported", null],
    ]);
    expect(
      queryDatabase<{ id: string }>(
        dataDir,
        "SELECT id FROM passages WHERE document_id = ? AND deleted_at IS NULL",
        [document.id],
      ),
    ).toEqual(passagesBefore);
  });
});

describe("a Library read again", () => {
  // protects=a search vector, which an online model is sent the text for and paid for, is made again only for a Passage that reads otherwise; fails_when=the whole Document is embedded again
  test("only the Passages whose text changed are embedded again", async () => {
    const dataDir = await createTempDataFolder();
    const embedder = createControlledEmbedder();
    const rows = Array.from({ length: 240 }, (_, at) => [
      `Ferry ${at + 1}`,
      at === 120 ? time(14, 3) : `Berth ${at + 1}`,
      `Crew of the ferry ${at + 1}, on duty the whole week`,
    ]);
    const first = opened(startCore(dataDir, { embedder }));
    await turnOnEmbeddings(first);
    const [document] = (await addAndProcess(first, [
      await writeSourceFile(
        await createSourceFolder(),
        "Berths.xlsx",
        timetable("Berths", [["Ferry", "Berth", "Crew"], ...rows]),
      ),
    ])) as [Document];
    first.close();
    const passages = () =>
      queryDatabase<{ id: string; text: string; embedded: number }>(
        dataDir,
        `SELECT id, text, embedding IS NOT NULL AS embedded FROM passages
         WHERE document_id = ? AND deleted_at IS NULL ORDER BY position`,
        [document.id],
      );
    const before = passages();
    expect(before.length).toBeGreaterThan(3);
    asReadBefore(dataDir, document, WAS);
    const embedded = embedder.texts.length;

    const second = opened(startCore(dataDir, { embedder }));
    await waitForProcessing(second, [document.id]);
    expect(versionOf(dataDir, document)).toBe(PROCESSING_VERSION);
    expect(passages()).toEqual(before);
    const again = embedder.texts.slice(embedded);
    expect(again.length).toBe(before.filter(({ text }) => text.includes("14:03")).length);
    expect(again.every((text) => text.includes("14:03"))).toBe(true);
  });

  // protects=a file that can't be found when its Library is read again keeps its text and isn't shown as failed; fails_when=the Document says it can't be read, or its words can't be found
  test("a file that is gone keeps the text it had", async () => {
    const dataDir = await createTempDataFolder();
    const [made] = TIMETABLES;
    const path = await writeSourceFile(
      await createSourceFolder(),
      made.name,
      timetable(made.sheet, made.rows),
    );
    const first = opened(startCore(dataDir));
    const [document] = (await addAndProcess(first, [path])) as [Document];
    first.close();
    asReadBefore(dataDir, document, WAS);
    await rm(path);

    const second = opened(startCore(dataDir));
    await waitForProcessing(second, [document.id]);
    await second.reconcileDocuments();
    const [now] = await second.listDocuments();
    expect(now?.status).toBe("ready");
    expect(now?.failure).toBeNull();
    expect((await second.readDocumentText(document.id)).pages[0]?.text).toContain(
      "1899-12-30 14:03:00",
    );
  });

  // protects=a file whose reading by the newer version stops the app each time is read once more, after every other, then left alone at every start with its old text in use, saying why with Retry; fails_when=it is queued again at a later start, or once its file was only touched, or its old text is gone; no_claim=what stopped the app: each stop is the data folder as it is when that reading has begun
  test("a file that stops the app each time it is read keeps its old text and waits for Retry", async () => {
    let dataDir = await createTempDataFolder();
    const folder = await createSourceFolder();
    const [made, other] = TIMETABLES;
    const path = await writeSourceFile(folder, made.name, timetable(made.sheet, made.rows));
    const first = opened(startCore(dataDir));
    const documents = await addAndProcess(first, [
      path,
      await writeSourceFile(folder, other.name, timetable(other.sheet, other.rows)),
    ]);
    const [bad, good] = documents as [Document, Document];
    first.close();
    for (const document of documents) asReadBefore(dataDir, document, WAS);

    /** A start that ends as soon as the file at fault is being read, and what it read by then. */
    const stopped = async () => {
      const next = await createTempDataFolder();
      const core = opened(startCore(dataDir));
      const read: string[] = [];
      const ended = new Promise<void>((resolve) =>
        core.on("document.status", ({ id, status }) => {
          if (status !== "ready" && status !== "extracting") return;
          read.push(`${id === bad.id ? "bad" : "good"} ${status}`);
          if (id !== bad.id || status !== "extracting") return;
          cpSync(dataDir, next, { recursive: true, filter: (each) => !each.endsWith("-shm") });
          resolve();
        }),
      );
      await ended;
      core.close();
      dataDir = next;
      return read;
    };
    await stopped();
    expect((await stopped()).slice(-1)).toEqual(["bad extracting"]);
    expect(versionOf(dataDir, good)).toBe(PROCESSING_VERSION);

    const now = async (core: Core) =>
      (await core.listDocuments()).find(({ id }) => id === bad.id) as Document;
    for (const touched of [false, true, false]) {
      const core = opened(startCore(dataDir));
      const read: string[] = [];
      core.on("document.status", ({ status }) => read.push(status));
      if (touched) await utimes(path, new Date(), new Date(Date.now() + 5_000));
      await core.reconcileDocuments();
      expect(await now(core)).toMatchObject({ failure: { reason: "app-stopped" } });
      expect(read.filter((status) => status === "queued" || status === "extracting")).toEqual([]);
      expect((await core.readDocumentText(bad.id)).pages[0]?.text).toContain("1899-12-30 14:03:00");
      expect(await core.searchPassages(made.row, { mode: "keyword" })).toHaveLength(1);
      core.close();
    }

    const last = opened(startCore(dataDir));
    await last.retryDocument(bad.id);
    await waitForProcessing(last, [bad.id]);
    expect((await now(last)).failure).toBeNull();
    expect((await last.readDocumentText(bad.id)).pages[0]?.text).toContain("\t14:03");
  });

  // protects=a row of a CSV cited while its cells ran together, and its rows were counted otherwise, is still that row; fails_when=the highlight is lost, or marks the row that has its old number now
  test("a CSV's row keeps its highlight though its number and cells changed", async () => {
    const dataDir = await createTempDataFolder();
    const folder = await createSourceFolder();
    const first = opened(startCore(dataDir));
    const [document, earlier] = (await addAndProcess(first, [
      await writeSourceFile(
        folder,
        "Berths.csv",
        'sep=|\nItem|Amount\nCrane 起重机|"two\nlines"\nQuay 码头|9,5\nFerry 渡轮|7,5\nShed 仓库|4,5\n',
      ),
      await writeSourceFile(
        folder,
        "As read before.csv",
        '"sep=|"\n"Item|Amount"\n"Crane 起重机|""two"\n"lines"""\n"Quay 码头|9,5"\n"Ferry 渡轮|7,5"\n"Shed 仓库|4,5"\n'.replace(
          "sep",
          "Sep ",
        ),
      ),
    ])) as [Document, Document];
    first.close();
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    for (const [table, columns] of [
      ["document_pages", "text, label, anchors"],
      ["passages", "text, window_from, window_to"],
    ]) {
      db.run(
        `UPDATE ${table} SET (${columns}) = (SELECT ${columns} FROM ${table} WHERE document_id = ?) WHERE document_id = ?`,
        [earlier.id, document.id],
      );
    }
    db.close();

    const second = opened(startCore(dataDir));
    const highlight = await second.createAnnotation({
      documentId: document.id,
      parts: [{ unit: null, text: "Quay 码头|9,5" }],
      colour: "yellow",
    });
    expect(highlight.location).toMatchObject({ kind: "rows", from: 5, to: 5 });
    const name = await second.createAnnotation({
      documentId: document.id,
      parts: [{ unit: null, text: "Ferry 渡轮" }],
      colour: "green",
    });
    expect(name.location).toMatchObject({ kind: "rows", from: 6, to: 6 });
    second.close();
    readAgainFrom(dataDir, document, EARLIER_VERSION);

    const third = opened(startCore(dataDir));
    await waitForProcessing(third, [document.id]);
    const kept = await third.listAnnotations(document.id);
    expect(kept.find(({ id }) => id === highlight.id)).toMatchObject({
      check: "found",
      quote: "Quay 码头 9,5",
      location: { kind: "rows", from: 3, to: 3 },
    });
    expect(kept.find(({ id }) => id === name.id)).toMatchObject({
      check: "found",
      quote: "Ferry 渡轮",
      location: { kind: "rows", from: 4, to: 4 },
    });
  });

  // protects=a highlight of one of two cells that read alike stays on its own, and one deleted meanwhile comes back in today's words; fails_when=it moves to the first cell with that time, or is restored with the words of the earlier reading
  test("two rows with the same time, one highlight of them deleted and restored", async () => {
    const dataDir = await createTempDataFolder();
    const first = opened(startCore(dataDir));
    const [document] = (await addAndProcess(first, [
      await writeSourceFile(
        await createSourceFolder(),
        "Ferries.xlsx",
        timetable("Ferries", [
          ["Ferry 渡轮", "Leaves 开船", "Crew"],
          ["Northern Star", time(14, 3), "Six deckhands"],
          ["南十字号", time(14, 3), "四名水手"],
        ]),
      ),
    ])) as [Document];
    first.close();
    asReadBefore(dataDir, document, WAS);
    readAgainFrom(dataDir, document, PROCESSING_VERSION);
    const second = opened(startCore(dataDir));
    const highlighted = async (text: string) =>
      second.createAnnotation({
        documentId: document.id,
        parts: [{ unit: null, text }],
        colour: "yellow",
      });
    const alone = await highlighted("14:03:00\t四名水手");
    const deleted = await highlighted("南十字号\t1899-12-30 14:03:00");
    await second.deleteAnnotation(deleted.id);
    second.close();
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    db.run("UPDATE document_annotations SET quote = '1899-12-30 14:03:00' WHERE id = ?", [
      alone.id,
    ]);
    db.close();
    readAgainFrom(dataDir, document, EARLIER_VERSION);

    const third = opened(startCore(dataDir));
    await waitForProcessing(third, [document.id]);
    await third.restoreAnnotation(deleted.id);
    const kept = await third.listAnnotations(document.id);
    expect(kept.find(({ id }) => id === alone.id)).toMatchObject({
      check: "found",
      quote: "14:03",
      location: { kind: "rows", from: 3, to: 3 },
    });
    expect(kept.find(({ id }) => id === deleted.id)).toMatchObject({
      check: "found",
      quote: "南十字号 14:03",
      location: { kind: "rows", from: 3, to: 3 },
    });
  });

  // protects=two cells of a row that read alike keep a highlight each, in their own words now, and still do once the file is saved again; fails_when=one takes the other's words and place, or is lost at the next version for standing in two places
  test("two cells of a row that read alike, one of them a time", async () => {
    const dataDir = await createTempDataFolder();
    const path = join(await createSourceFolder(), "Ferries.xlsx");
    const stamp = "1899-12-30 14:03:00";
    const file = (crew: string) =>
      timetable("Ferries", [
        ["Ferry 渡轮", "Leaves 开船", "As typed 原文"],
        ["Northern Star", time(14, 3), stamp],
        ["南十字号", time(14, 3), crew],
      ]);
    await writeFile(path, file("四名水手"));
    const first = opened(startCore(dataDir));
    const [document] = (await addAndProcess(first, [path])) as [Document];
    first.close();
    asReadBefore(dataDir, document, { "\t14:03": `\t${stamp}` });
    readAgainFrom(dataDir, document, PROCESSING_VERSION);
    const second = opened(startCore(dataDir));
    const highlighted = (around: { before?: string; after?: string }) =>
      second.createAnnotation({
        documentId: document.id,
        parts: [{ unit: null, text: stamp, ...around }],
        colour: "yellow",
      });
    const timed = await highlighted({ before: "Northern Star\t" });
    const typed = await highlighted({ before: `Northern Star\t${stamp}\t` });
    expect([timed.quote, typed.quote]).toEqual([stamp, stamp]);
    second.close();
    readAgainFrom(dataDir, document, EARLIER_VERSION);

    const third = opened(startCore(dataDir));
    await waitForProcessing(third, [document.id]);
    const cells = async () => {
      const kept = await third.listAnnotations(document.id);
      return [timed, typed].map(({ id }) => {
        const each = kept.find((one) => one.id === id);
        const at = each?.location?.kind === "rows" ? each.location : null;
        return [each?.missing, each?.quote, at?.from, at?.columns?.from];
      });
    };
    const expected = [
      [false, "14:03", 2, 1],
      [false, stamp, 2, 2],
    ];
    expect(await cells()).toEqual(expected);

    await writeFile(path, file("五名水手"));
    await third.reconcileDocuments();
    await waitForProcessing(third, [document.id]);
    expect((await third.readDocumentText(document.id)).pages[0]?.text).toContain("五名水手");
    expect(await cells()).toEqual(expected);
  });

  // protects=a region the User drew on a page stays drawn when the words in it read otherwise; fails_when=the highlight keeps its words and loses its frame
  test("a region of a page keeps its frame", async () => {
    const dataDir = await createTempDataFolder();
    const first = opened(startCore(dataDir));
    const [document] = (await addAndProcess(first, [
      await writeSourceFile(
        await createSourceFolder(),
        "Fees.pdf",
        buildPdf([{ lines: ["Fees of the harbour", "A small boat pays 4.50 a night."] }]),
      ),
    ])) as [Document];
    first.close();
    asReadBefore(dataDir, document, { "4.50 a night": "4 .50 a night" });
    readAgainFrom(dataDir, document, PROCESSING_VERSION);
    const area = { x: 0.1, y: 0.1, width: 0.5, height: 0.2 };
    const second = opened(startCore(dataDir));
    const highlight = await second.createAnnotation({
      documentId: document.id,
      parts: [{ unit: 1, text: "A small boat pays 4 .50 a night." }],
      area,
      unit: 1,
      colour: "yellow",
    });
    expect(highlight.location).toMatchObject({ area });
    second.close();
    readAgainFrom(dataDir, document, EARLIER_VERSION);

    const third = opened(startCore(dataDir));
    await waitForProcessing(third, [document.id]);
    const [kept] = await third.listAnnotations(document.id);
    expect(kept).toMatchObject({
      check: "found",
      quote: "A small boat pays 4.50 a night.",
      location: { area },
    });
  });

  // protects=a search vector is of the text its Passage has; fails_when=one asked for before the file was read again is kept for the new words
  test("a vector that comes back after its Passage changed isn't kept", async () => {
    const dataDir = await createTempDataFolder();
    const embedder = createControlledEmbedder();
    const embed = embedder.embed.bind(embedder);
    let changed = false;
    embedder.embed = async (text) => {
      const vector = await embed(text);
      if (!changed) {
        changed = true;
        const db = openDatabase(join(dataDir, DATABASE_FILE));
        db.run("UPDATE passages SET text = 'The ferry leaves at 14:03.'");
        db.close();
      }
      return vector;
    };
    const core = opened(startCore(dataDir, { embedder }));
    await turnOnEmbeddings(core);
    await addAndProcess(core, [
      await writeSourceFile(await createSourceFolder(), "Ferry.txt", "The ferry leaves in 1899."),
    ]);
    expect(embedder.texts).toHaveLength(2);
    expect(embedder.texts[1]).toContain("14:03");
  });

  // protects=a sentence moved in a Word file, once read at both places, stays cited with its own words; fails_when=the highlight takes a line that is only read now beside its old place
  test("a highlight of a moved sentence follows it, not the line beside it", async () => {
    const dataDir = await createTempDataFolder();
    const moved = "北码头收入增至 44,031 万元。";
    const first = opened(startCore(dataDir));
    const [document] = (await addAndProcess(first, [
      await writeSourceFile(
        await createSourceFolder(),
        "码头.docx",
        wordFile({
          body: [
            paragraph("展望", { style: "Heading1" }),
            paragraph("码头明年扩建。"),
            paragraph("货运收入 65,624 元"),
            paragraph("成本与人员", { style: "Heading1" }),
            paragraph("港口人工成本不变。"),
            paragraph("付款条款", { style: "Heading1" }),
            paragraph(moved),
          ].join(""),
        }),
      ),
    ])) as [Document];
    const { pages } = await first.readDocumentText(document.id);
    const [before, after] = ["货运收入", moved].map(
      (words) => pages.find(({ text }) => text.includes(words))?.page,
    ) as [number, number];
    first.close();
    asReadBefore(dataDir, document, { "货运收入 65,624 元": "" }, [{ page: before, line: moved }]);
    readAgainFrom(dataDir, document, PROCESSING_VERSION);

    const second = opened(startCore(dataDir));
    await second.createAnnotation({
      documentId: document.id,
      parts: [{ unit: before, text: moved }],
      colour: "yellow",
    });
    second.close();
    readAgainFrom(dataDir, document, EARLIER_VERSION);

    const third = opened(startCore(dataDir));
    await waitForProcessing(third, [document.id]);
    const [kept] = await third.listAnnotations(document.id);
    expect(kept).toMatchObject({ check: "found", quote: moved, pageFrom: after });
  });

  // protects=a line of a page that is read once now, as a running line is, stays cited where it stood; fails_when=the Citation says its words aren't in the file, or opens another page
  test("a Citation of a running line stays on its page", async () => {
    const dataDir = await createTempDataFolder();
    const line = "Harbour board, draft for comment";
    const pages = [
      "The ferry terminal opens in the spring.",
      "The second berth is dredged every other year.",
      "Night crossings end when the bridge opens.",
    ].map((text) => ({ lines: [line, text] }));
    const first = opened(startCore(dataDir));
    const [document] = (await addAndProcess(first, [
      await writeSourceFile(await createSourceFolder(), "Berths.pdf", buildPdf(pages)),
    ])) as [Document];
    const read = (await first.readDocumentText(document.id)).pages.map(({ text }) => text);
    expect(read.filter((text) => text.includes(line))).toHaveLength(1);
    first.close();
    asReadBefore(dataDir, document, {}, [{ page: 3, line }]);
    readAgainFrom(dataDir, document, PROCESSING_VERSION);

    const second = opened(startCore(dataDir));
    const mind = await second.createMind({ title: "Berths" });
    const client = await connectToMind(second, mind.id);
    const cited = {
      passageId: null,
      documentId: document.id,
      documentName: document.name,
      contentHash: document.contentHash,
      quote: line,
      pageFrom: 3,
      pageTo: 3,
      location: { kind: "page", page: 3 },
      check: "found",
    };
    writeMind(client, [{ type: "paragraph", content: [{ type: "citation", attrs: cited }] }]);
    await client.settled();
    second.close();
    readAgainFrom(dataDir, document, EARLIER_VERSION);

    const third = opened(startCore(dataDir));
    await waitForProcessing(third, [document.id]);
    expect((await third.readDocumentText(document.id)).pages[2]?.text).not.toContain(line);
    const recheck = checkedResult(
      await third.recheckCitation({
        documentId: document.id,
        quote: line,
        pageFrom: 3,
        pageTo: 3,
        mindId: mind.id,
      }),
    );
    expect(recheck.check).toBe("found");
  });

  // protects=pages recognised from their pictures aren't recognised again (#5198); fails_when=a PDF scanned whole is read again at the next start
  test("a PDF scanned whole is taken as read", async () => {
    const dataDir = await createTempDataFolder();
    const first = opened(startCore(dataDir));
    const path = await writeSourceFile(
      await createSourceFolder(),
      "Letter.pdf",
      buildPdf([{ lines: ["Dear harbour master"] }, { lines: ["Yours, the board"] }]),
    );
    const [document] = (await addAndProcess(first, [path])) as [Document];
    first.close();
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    db.run(`UPDATE document_pages SET label = '{"scan":{"reader":"earlier"}}'`);
    db.close();
    readAgainFrom(dataDir, document, EARLIER_VERSION);
    const second = opened(startCore(dataDir));
    expect((await second.listDocuments())[0]?.status).toBe("ready");
    expect(versionOf(dataDir, document)).toBe(PROCESSING_VERSION);
  });

  // protects=a highlight whose words a newer read leaves out is marked missing while keeping its quote and note, and returns if a later read has the words again; fails_when=restateAnnotations skips a leftOut row so it stays uncounted as missing
  test("a Word highlight whose words a newer read leaves out is marked missing and returns when read again", async () => {
    const dataDir = await createTempDataFolder();
    const sources = await createSourceFolder();
    const dropped = "Temporary draft stamp for review.";
    const path = await writeSourceFile(
      sources,
      "Harbour.docx",
      wordFile({
        body:
          paragraph("The ferry terminal opens in spring.") +
          paragraph("The second berth is dredged every year."),
      }),
    );
    const first = opened(startCore(dataDir));
    const [document] = (await addAndProcess(first, [path])) as [Document];
    first.close();

    // Simulate an earlier reading that included a line the newer reader leaves out.
    asReadBefore(dataDir, document, {}, [{ page: 1, line: dropped }]);
    readAgainFrom(dataDir, document, PROCESSING_VERSION);

    const second = opened(startCore(dataDir));
    const highlight = await second.createAnnotation({
      documentId: document.id,
      parts: [{ unit: 1, text: dropped }],
      colour: "blue",
      note: "Keep an eye on this stamp.",
    });
    expect(highlight).toMatchObject({ missing: false, check: "found", quote: dropped });
    second.close();

    // Trigger the newer read of the same file, which no longer reads the line.
    readAgainFrom(dataDir, document, EARLIER_VERSION);
    const third = opened(startCore(dataDir));
    await waitForProcessing(third, [document.id]);

    const [afterDrop] = await third.listAnnotations(document.id);
    expect(afterDrop).toMatchObject({
      id: highlight.id,
      missing: true,
      check: "not-found",
      checkReason: "quote-not-on-pages",
      passageId: null,
      quote: dropped,
      note: "Keep an eye on this stamp.",
      colour: "blue",
    });

    // A later read that has the words again brings the highlight back.
    await writeFile(
      path,
      wordFile({
        body:
          paragraph("The ferry terminal opens in spring.") +
          paragraph("The second berth is dredged every year.") +
          paragraph(dropped),
      }),
    );
    await third.reconcileDocuments();
    await waitForProcessing(third, [document.id]);

    const [returned] = await third.listAnnotations(document.id);
    expect(returned).toMatchObject({
      id: highlight.id,
      missing: false,
      check: "found",
      quote: dropped,
      note: "Keep an eye on this stamp.",
      colour: "blue",
    });
  });

  // protects=a missing highlight that gains a positive restatement on a same-bytes reread is checked again and returns; fails_when=restateAnnotations updates the quote and anchor while leaving missing=1 and the same content_hash so reanchor skips it
  test("a missing highlight that gains a positive restatement on a same-bytes reread returns", async () => {
    const dataDir = await createTempDataFolder();
    const path = join(await createSourceFolder(), "Ferries.xlsx");
    const stamp = "1899-12-30 14:03:00";
    await writeFile(
      path,
      timetable("Ferries", [
        ["Ferry", "Leaves"],
        ["Northern Star", time(14, 3)],
      ]),
    );
    const first = opened(startCore(dataDir));
    const [document] = (await addAndProcess(first, [path])) as [Document];
    first.close();

    asReadBefore(dataDir, document, { "\t14:03": `\t${stamp}` });
    readAgainFrom(dataDir, document, PROCESSING_VERSION);
    const second = opened(startCore(dataDir));
    const highlight = await second.createAnnotation({
      documentId: document.id,
      parts: [{ unit: null, text: stamp, before: "Northern Star\t" }],
      colour: "yellow",
      note: "Check departure.",
    });
    expect(highlight).toMatchObject({ missing: false, quote: stamp });
    second.close();

    // Mark the highlight missing on the same version (as an earlier left-out reread leaves it).
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    try {
      db.run(
        `UPDATE document_annotations
           SET passage_id = NULL, check_state = 'not-found', check_reason = 'quote-not-on-pages', missing = 1
         WHERE id = ?`,
        [highlight.id],
      );
    } finally {
      db.close();
    }

    // Trigger a same-bytes reread that restates 1899-12-30 14:03:00 -> 14:03.
    readAgainFrom(dataDir, document, EARLIER_VERSION);
    const third = opened(startCore(dataDir));
    await waitForProcessing(third, [document.id]);

    const [recovered] = await third.listAnnotations(document.id);
    expect(recovered).toMatchObject({
      id: highlight.id,
      missing: false,
      check: "found",
      quote: "14:03",
      note: "Check departure.",
    });
  });
});
