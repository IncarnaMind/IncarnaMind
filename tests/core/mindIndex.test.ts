import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import type { JSONContent } from "@tiptap/core";
import { describe, expect, onTestFinished, test, vi } from "vitest";
import * as Y from "yjs";
import {
  BLOCK_ID_ATTRIBUTE,
  CHART_NODE,
  type Core,
  DATABASE_FILE,
  DOCUMENT_CHIP_NODE,
  type Document,
  type DocumentTextMatch,
  MIND_CONTENT_FIELD,
  type MindTextMatch,
  NOTE_TAB_NODE,
  NOTE_TAB_TITLE_ATTRIBUTE,
  PROPOSAL_ATTRIBUTE,
  WORD_ATOM_NODE,
  WORD_BLOCK_NODE,
} from "../../src/core";
import { plainWords, readTextOf } from "../../src/core/answers/checks/readText";
import { elementMarkdown } from "../../src/core/answers/contextText";
import { KEYWORDS_INDEX_VERSION, PROCESSING_VERSION } from "../../src/core/documents/processing";
import { createMindContent, type MindContent } from "../../src/core/mindContent";
import { createMindIndex, MIND_INDEX_VERSION } from "../../src/core/mindIndex";
import { createMinds } from "../../src/core/minds";
import { blockText, plainText } from "../../src/core/mindText";
import { type Database, migrate, openDatabase, type SqlValue } from "../../src/core/storage";
import { createTempDataFolder, queryDatabase, startCore } from "../helpers/core";
import {
  addAndProcess,
  createSourceFolder,
  waitForDocuments,
  waitForProcessing,
  writeSourceFile,
} from "../helpers/documents";
import { connectToMind, type MindClient, typeInto } from "../helpers/mindClient";
import { editMind, heading, note, writeMind } from "../helpers/minds";

/** The words inside Minds and Documents, through the core's interface as ⌘K uses it (#116). */

async function mindWith(core: Core, blocks: JSONContent[]): Promise<[string, MindClient]> {
  const { id } = await core.createMind();
  const client = await connectToMind(core, id);
  writeMind(client, blocks);
  await client.settled();
  return [id, client];
}

/** The words a match marks, as the palette makes them bold. */
const marked = (match: Pick<MindTextMatch, "excerpt" | "highlights">) =>
  match.highlights.map((range) => match.excerpt.slice(range.start, range.end));

const bulletList = (...items: string[]): JSONContent => ({
  type: "bulletList",
  attrs: { id: randomUUID() },
  content: items.map((text) => ({
    type: "listItem",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  })),
});

describe("searching inside Minds", () => {
  test("a word only inside a Mind is found, with an excerpt and the heading it sits under", async () => {
    const core = startCore(await createTempDataFolder());
    const [supplier] = await mindWith(core, [
      heading(1, "Supplier review"),
      note("Aldermoor Freight runs the cold chain."),
      heading(2, "Termination"),
      note("Either party may end the agreement on ninety days' written notice."),
    ]);
    await mindWith(core, [note("Notes from the stand-up about the Leeds account.")]);

    const [match, ...others] = await core.searchMinds("ninety");
    expect(others).toEqual([]);
    expect(match).toMatchObject({ mindId: supplier, heading: "Termination" });
    expect(match?.excerpt).toBe(
      "Either party may end the agreement on ninety days' written notice.",
    );
    expect(marked(match as MindTextMatch)).toEqual(["ninety"]);

    expect(await core.searchMinds("giraffe")).toEqual([]);
    expect(await core.searchMinds("  ")).toEqual([]);
  });

  test("a Chinese word is found, written in simplified or traditional characters", async () => {
    const core = startCore(await createTempDataFolder());
    const [finance] = await mindWith(core, [note("本季度的财务报表显示利润增长了百分之十二。")]);
    await mindWith(core, [note("会议纪要：下周讨论招聘计划。")]);

    for (const query of ["财务", "財務", "利润增长"]) {
      const found = await core.searchMinds(query);
      expect(
        found.map((match) => match.mindId),
        query,
      ).toEqual([finance]);
    }
    // The words as the index splits them: "财务报表" is one, which "财务" begins.
    const [match] = await core.searchMinds("财务");
    expect(marked(match as MindTextMatch)).toEqual(["财务报表"]);
  });

  test("every word must be somewhere in the Mind, the last one maybe still being typed", async () => {
    const core = startCore(await createTempDataFolder());
    const [parks] = await mindWith(core, [
      note("Irrigated parks cool the streets around them."),
      note("The effect is strongest on windless nights."),
    ]);

    const ids = async (query: string) =>
      (await core.searchMinds(query)).map((match) => match.mindId);
    expect(await ids("parks windless")).toEqual([parks]);
    expect(await ids("irrig")).toEqual([parks]);
    expect(await ids("parks wind")).toEqual([parks]);
    expect(await ids("parks giraffe")).toEqual([]);
    // The Block with both words is the one shown.
    const [match] = await core.searchMinds("windless nights");
    expect(match?.excerpt).toBe("The effect is strongest on windless nights.");

    // A Mind with both words in one Block comes before one with them in two.
    const [together] = await mindWith(core, [note("Parks feel cooler on windless evenings.")]);
    expect(await ids("parks windless")).toEqual([together, parks]);
  });

  // protects=a sentence remembered word for word is found first, in Notes and in Documents (#5078); fails_when=a text that repeats its words apart from each other comes above the one that has the sentence.
  test("the exact words typed come first, before texts that hold them apart", async () => {
    const core = startCore(await createTempDataFolder());
    const apart =
      "Notice to the landlord. The period of the lease. A notice, a period, a notice: the period of notice.";
    const exact = `${"The tenant keeps the garden and the shed in order. ".repeat(6)}The notice period is ninety days.`;
    await mindWith(core, [note(apart)]);
    const [wanted] = await mindWith(core, [note(exact)]);
    expect((await core.searchMinds("notice period")).map((each) => each.mindId)[0]).toBe(wanted);

    const sources = await createSourceFolder();
    const documents = await addAndProcess(core, [
      await writeSourceFile(sources, "Apart.md", `${apart}\n`),
      await writeSourceFile(sources, "Exact.md", `${exact}\n`),
    ]);
    const found = await core.searchDocumentText("notice period");
    expect(found).toHaveLength(2);
    expect(found[0]?.documentId).toBe(documents.find((each) => each.name === "Exact")?.id);
    expect(marked(found[0] as DocumentTextMatch)).toEqual(["notice period"]);
  });

  // protects=a long sentence pasted into Search is marked where it stands (#5078); fails_when=one longer than the excerpt is found with nothing marked, or its Document drops to the word matches.
  test("a sentence longer than the excerpt is marked as far as it shows", async () => {
    const core = startCore(await createTempDataFolder());
    const sentence =
      "the tenant gives notice in writing at least ninety days before the end of the lease and hands back every key of the building to the landlord or to the person the landlord has named";
    const text = `Under this contract of tenancy ${sentence}.`;
    await mindWith(core, [note(text)]);
    const sources = await createSourceFolder();
    await addAndProcess(core, [await writeSourceFile(sources, "Lease.md", `${text}\n`)]);

    const [inNote] = await core.searchMinds(sentence);
    const [inFile] = await core.searchDocumentText(sentence);
    for (const found of [inNote, inFile]) {
      const [only, ...others] = found?.highlights ?? [];
      expect(others).toEqual([]);
      const shown = found?.excerpt.slice(only?.start, only?.end) ?? "";
      expect(shown.length).toBeGreaterThan(100);
      expect(sentence.startsWith(shown)).toBe(true);
    }
  });

  test("words just typed are found at once, and words taken out are not", async () => {
    const core = startCore(await createTempDataFolder());
    const [id, client] = await mindWith(core, [note("Tides in Bergen")]);
    expect(await core.searchMinds("Bergen")).toHaveLength(1);

    typeInto(client, 0, "Tides in Bergen".length, " and the moon");
    await client.settled();
    expect((await core.searchMinds("moon")).map((match) => match.mindId)).toEqual([id]);

    editMind(client, () => [note("Tides in Oslo")]);
    await client.settled();
    expect(await core.searchMinds("Bergen")).toEqual([]);
    expect(await core.searchMinds("Oslo")).toHaveLength(1);
  });

  test("the index follows the User's typing by itself, once the Mind is quiet", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    const [, client] = await mindWith(core, [note("Tides")]);
    typeInto(client, 0, "Tides".length, " in Bergen");
    await client.settled();

    await vi.waitFor(
      () =>
        expect(
          queryDatabase<{ text: string }>(
            dataDir,
            "SELECT text FROM mind_blocks WHERE deleted_at IS NULL",
          ),
        ).toEqual([{ text: "Tides in Bergen" }]),
      { timeout: 10_000, interval: 50 },
    );
  });

  test("lines of a list or a table never run together, and a footnote's words are found", async () => {
    const core = startCore(await createTempDataFolder());
    await mindWith(core, [
      bulletList("apple", "banana"),
      {
        type: "paragraph",
        attrs: { id: randomUUID() },
        content: [
          { type: "text", text: "Rainfall" },
          {
            type: "footnote",
            content: [{ type: "text", text: "Measured at Schiphol" }],
          },
        ],
      },
    ]);
    expect(await core.searchMinds("banana")).toHaveLength(1);
    expect(await core.searchMinds("applebanana")).toEqual([]);
    expect(await core.searchMinds("Schiphol")).toHaveLength(1);
  });

  test("a Mind in Recently deleted isn't found until it is restored, and deleted permanently its words go", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    const [id] = await mindWith(core, [note("Quarterly forecast for the Leeds office")]);
    expect(await core.searchMinds("forecast")).toHaveLength(1);

    await core.deleteMind(id);
    expect(await core.searchMinds("forecast")).toEqual([]);
    await core.restore([{ kind: "mind", id }]);
    expect((await core.searchMinds("forecast")).map((match) => match.mindId)).toEqual([id]);

    await core.deleteMind(id);
    await core.deletePermanently([{ kind: "mind", id }]);
    expect(
      queryDatabase(dataDir, "SELECT text FROM mind_blocks WHERE text <> '' OR deleted_at IS NULL"),
    ).toEqual([]);
    expect(queryDatabase(dataDir, "SELECT rowid FROM mind_blocks_fts")).toEqual([]);
  });

  test("Minds written before the index, or stored to after it last read them, are read in the background after the next start", async () => {
    const dataDir = await createTempDataFolder();
    const first = startCore(dataDir);
    await mindWith(first, [note("Harbour pilots in Rotterdam")]);
    const [later] = await mindWith(first, [note("Ferry timetables")]);
    first.close();

    const db = openDatabase(join(dataDir, DATABASE_FILE));
    try {
      // The first as if written before the index existed; the second as if the app quit before reading it again.
      db.run("DELETE FROM mind_blocks WHERE mind_id <> ?", [later]);
      db.run("DELETE FROM mind_block_reads WHERE mind_id <> ?", [later]);
      db.run("UPDATE mind_blocks SET text = 'Ferry' WHERE mind_id = ?", [later]);
      db.run("UPDATE mind_block_reads SET updated_at = '2000-01-01T00:00:00.000Z'");
    } finally {
      db.close();
    }

    const core = startCore(dataDir);
    await vi.waitFor(
      async () => {
        expect(await core.searchMinds("Rotterdam")).toHaveLength(1);
        expect(await core.searchMinds("timetables")).toHaveLength(1);
      },
      { timeout: 10_000, interval: 50 },
    );
  });
});

describe("searching the words in Documents", () => {
  test("finds Documents by words in their text, not by their name alone, one Passage each", async () => {
    const core = startCore(await createTempDataFolder());
    const folder = await createSourceFolder();
    const msa = await writeSourceFile(
      folder,
      "Aldermoor MSA.txt",
      "Either party may end this contract for convenience on ninety days' written notice.",
    );
    const handbook = await writeSourceFile(
      folder,
      "员工手册.txt",
      "试用期结束后，合同的通知期为三十天。",
    );
    const [msaDoc, handbookDoc] = await addAndProcess(core, [msa, handbook]);

    const [match, ...others] = await core.searchDocumentText("ninety notice");
    expect(others).toEqual([]);
    expect(match).toMatchObject({ documentId: msaDoc?.id, pageFrom: 1 });
    expect(marked(match as DocumentTextMatch)).toEqual(["ninety", "notice"]);

    expect(await core.searchDocumentText("Aldermoor")).toEqual([]);
    expect(await core.searchDocumentText("ninety giraffe")).toEqual([]);
    expect((await core.searchDocumentText("通知期")).map((each) => each.documentId)).toEqual([
      handbookDoc?.id,
    ]);
  });
  test("returns as many Documents as asked for, 20 unless asked, and refuses a limit outside 1 to 200", async () => {
    const core = startCore(await createTempDataFolder());
    const folder = await createSourceFolder();
    const files = await Promise.all(
      Array.from({ length: 22 }, (_, n) =>
        writeSourceFile(folder, `Tide table ${n}.txt`, `Spring tides at the harbour, week ${n}.`),
      ),
    );
    await addAndProcess(core, files);

    expect(await core.searchDocumentText("spring tides")).toHaveLength(20);
    expect(await core.searchDocumentText("spring tides", { limit: 200 })).toHaveLength(22);
    expect(await core.searchDocumentText("spring tides", { limit: 3 })).toHaveLength(3);
    for (const limit of [0, 201, 2.5]) {
      await expect(core.searchDocumentText("spring tides", { limit })).rejects.toThrow(
        "The limit must be a whole number from 1 to 200.",
      );
    }
  });

  test("leaves out a missing Document, and one long Document doesn't crowd out the others", async () => {
    const core = startCore(await createTempDataFolder());
    const folder = await createSourceFolder();
    const long = await writeSourceFile(
      folder,
      "Harbour log.txt",
      Array.from(
        { length: 6000 },
        (_, day) => `Day ${day}: the harbour pilot boarded the harbour pilot boat at dawn.`,
      ).join("\n\n"),
    );
    const filler = Array.from({ length: 300 }, (_, n) => `word${n}`).join(" ");
    const short = await writeSourceFile(
      folder,
      "Pilot rota.txt",
      `${filler} Each harbour pilot works four days. ${filler}`,
    );
    const gone = await writeSourceFile(folder, "Old rota.txt", "The harbour pilot rota for 2019.");
    const [logDoc, rotaDoc, goneDoc] = await addAndProcess(core, [long, short, gone]);

    const found = async () =>
      (await core.searchDocumentText("harbour pilot")).map((match) => match.documentId).sort();
    expect(await found()).toEqual([logDoc?.id, rotaDoc?.id, goneDoc?.id].sort());

    await rm(gone);
    await core.reconcileDocuments();
    await waitForDocuments(core, (listed) =>
      expect(listed.find((each) => each.id === goneDoc?.id)?.fileStatus).toBe("missing"),
    );
    expect(await found()).toEqual([logDoc?.id, rotaDoc?.id].sort());
  });
});

describe("each Mind's line under its name, for Home's Recent", () => {
  test("is the first line that isn't its name, as typed a moment ago; a Mind with none is left out", async () => {
    const core = startCore(await createTempDataFolder());
    const [titled] = await mindWith(core, [
      heading(1, "Supplier review"),
      note("Aldermoor Freight runs the cold chain."),
      note("Termination needs ninety days' notice."),
    ]);
    const [untitled, client] = await mindWith(core, [
      note("Notes from the stand-up about the Leeds account."),
      note("Hiring plan next week."),
    ]);
    const [empty] = await mindWith(core, []);

    const snippets = await core.listMindSnippets();
    expect(snippets).toEqual(
      expect.arrayContaining([
        { mindId: titled, text: "Aldermoor Freight runs the cold chain." },
        { mindId: untitled, text: "Hiring plan next week." },
      ]),
    );
    expect(snippets.map((each) => each.mindId)).not.toContain(empty);

    writeMind(client, [
      note("Notes from the stand-up about the Leeds account."),
      note("下周讨论招聘计划。"),
    ]);
    await client.settled();
    expect(await core.listMindSnippets()).toEqual(
      expect.arrayContaining([{ mindId: untitled, text: "下周讨论招聘计划。" }]),
    );
  });

  test("keeps a line that starts with the Mind's name, and skips only the title heading or the line the name comes from", async () => {
    const core = startCore(await createTempDataFolder());
    const short = await core.createMind({ title: "Q3" });
    const shortClient = await connectToMind(core, short.id);
    writeMind(shortClient, [note("Q3 revenue grew 4%."), note("Margins held.")]);
    await shortClient.settled();
    const [headed] = await mindWith(core, [heading(1, "Q3"), note("Q3 revenue grew 4%.")]);
    const long =
      "The harbour board met on Tuesday to agree the berth fees for next year and the dredging plan";
    const [cut] = await mindWith(core, [note(long), note("Fees rise by 3%.")]);

    const snippets = await core.listMindSnippets();
    expect(snippets).toEqual(
      expect.arrayContaining([
        { mindId: short.id, text: "Q3 revenue grew 4%." },
        { mindId: headed, text: "Q3 revenue grew 4%." },
        { mindId: cut, text: "Fees rise by 3%." },
      ]),
    );
  });

  test("follows a rename: the old title heading isn't shown as the line", async () => {
    const core = startCore(await createTempDataFolder());
    const [moorings] = await mindWith(core, [
      heading(1, "Moorings"),
      note("Berths are let by the year."),
    ]);
    await core.renameMind(moorings, "Mooring fees");

    expect(await core.listMindSnippets()).toEqual(
      expect.arrayContaining([{ mindId: moorings, text: "Berths are let by the year." }]),
    );
  });

  test("a Mind restored from Recently deleted has its line again, in the same session and after a restart", async () => {
    const dataDir = await createTempDataFolder();
    const first = startCore(dataDir);
    const [same] = await mindWith(first, [
      heading(1, "Tides"),
      note("Spring tides come twice a month."),
    ]);
    const [later] = await mindWith(first, [
      heading(1, "Ferries"),
      note("The last ferry leaves at ten."),
    ]);
    expect(await first.listMindSnippets()).toHaveLength(2);
    await first.deleteMind(same);
    await first.deleteMind(later);
    await first.restore([{ kind: "mind", id: same }]);
    expect(await first.listMindSnippets()).toEqual([
      { mindId: same, text: "Spring tides come twice a month." },
    ]);
    first.close();

    const core = startCore(dataDir);
    expect(await core.listMindSnippets()).toHaveLength(1);
    await core.restore([{ kind: "mind", id: later }]);
    expect(await core.listMindSnippets()).toEqual(
      expect.arrayContaining([{ mindId: later, text: "The last ferry leaves at ten." }]),
    );
  });

  test("a long line is kept only to its start", async () => {
    const core = startCore(await createTempDataFolder());
    const sentence = "The harbour master publishes the tide tables every Monday morning. ";
    const [log] = await mindWith(core, [heading(1, "Log"), note(sentence.repeat(30))]);

    const [snippet] = await core.listMindSnippets();
    expect(snippet?.mindId).toBe(log);
    expect(snippet?.text.startsWith(sentence.trim())).toBe(true);
    expect(Array.from(snippet?.text ?? "").length).toBeLessThanOrEqual(300);
  });

  test("saving one Mind reads only that Mind again: the same work for a Library of 3 Minds or of 30", async () => {
    const small = await workOfOneSave(3);
    const large = await workOfOneSave(30);
    expect(small.unchanged).toEqual({ minds: 0, blockRows: 0 });
    expect(large.unchanged).toEqual({ minds: 0, blockRows: 0 });
    expect(small.saved.minds).toBe(1);
    expect(large.saved).toEqual(small.saved);
  });
});

describe("a Mind read again after it was stored to (#1031)", () => {
  // protects=whoever follows a Note's text as it is typed (a live Meeting's words) is told once the Note is quiet and read, and never by a timer after the index closed: closing reads what is left at once; fails_when=a Mind stored to is read without being reported, or a report comes after close; no_claim=what the listener does with it.
  test("is reported once it is quiet, and closing reports what is left at once and nothing later", async () => {
    const reported: string[] = [];
    const { index, type, newMind } = await followedIndex({
      readAgain: (mindId) => reported.push(mindId),
      reportError: (error) => {
        throw error;
      },
    });
    const id = newMind();

    type(id, "Ask Dana about the Leeds office.");
    expect(reported).toEqual([]);
    vi.advanceTimersByTime(500);
    expect(reported).toEqual([id]);

    type(id, "Priya joins late.");
    index.close();
    expect(reported).toEqual([id, id]);
    type(id, "Tom sends the deck.");
    vi.advanceTimersByTime(10_000);
    expect(reported).toEqual([id, id]);
  });

  // protects=a listener that throws for one Note (the Meeting's words could not be read) costs that report alone: the Notes typed in after it are still read and reported, by the timer and at close, the error is reported, and the index still closes; fails_when=the throw leaves the loop, so the next Note is unread or unreported, or reaches the timer or close() uncaught, or the error is dropped; no_claim=what the listener does with a Note. Its twin with no throw is the test above.
  test("a listener that throws for one Mind leaves the next one read and reported, by the timer and at close, and the error is reported each time", async () => {
    const told: string[] = [];
    const errors: unknown[] = [];
    const unreadable = new Set<string>();
    const { db, index, type, newMind } = await followedIndex({
      readAgain: (mindId) => {
        told.push(mindId);
        if (unreadable.has(mindId)) throw new Error("The meeting's words could not be read.");
      },
      reportError: (error) => errors.push(error),
    });
    const first = newMind();
    const second = newMind();
    unreadable.add(first);
    const textOf = (mindId: string) =>
      db
        .all<{ text: string }>(
          "SELECT text FROM mind_blocks WHERE mind_id = ? AND deleted_at IS NULL ORDER BY position",
          [mindId],
        )
        .map((row) => row.text);

    type(first, "Ask Dana about the Leeds office.");
    type(second, "Priya joins late.");
    vi.advanceTimersByTime(500);
    expect(told).toEqual([first, second]);
    expect(errors.map(String)).toEqual(["Error: The meeting's words could not be read."]);
    expect(textOf(second)).toEqual(["Priya joins late."]);

    type(first, "Tom sends the deck.");
    type(second, "Maya books the room.");
    index.close();
    expect(told).toEqual([first, second, first, second]);
    expect(errors).toHaveLength(2);
    expect(textOf(second)).toEqual(["Maya books the room.", "Priya joins late."]);
    type(second, "Lumen Foods signs on Friday.");
    vi.advanceTimersByTime(10_000);
    expect(told).toHaveLength(4);
  });
});

/** Stores typed paragraphs to Minds, each as an open editor's update is. */
function typing(content: Pick<MindContent, "apply">) {
  const docs = new Map<string, Y.Doc>();
  return (mindId: string, text: string) => {
    const doc = docs.get(mindId) ?? new Y.Doc();
    docs.set(mindId, doc);
    const before = Y.encodeStateVector(doc);
    const paragraph = new Y.XmlElement("paragraph");
    paragraph.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
    paragraph.insert(0, [new Y.XmlText(text)]);
    doc.getXmlFragment(MIND_CONTENT_FIELD).insert(0, [paragraph]);
    content.apply(mindId, Y.encodeStateAsUpdate(doc, before));
  };
}

/** An index on fake timers that tells the test's listeners, with a way to make Minds and type in them. */
async function followedIndex(listeners: {
  readAgain(mindId: string): void;
  reportError(error: unknown): void;
}) {
  vi.useFakeTimers();
  onTestFinished(() => void vi.useRealTimers());
  const dataDir = await createTempDataFolder();
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  onTestFinished(() => db.close());
  migrate(db);
  let tick = 0;
  const now = () => new Date(Date.UTC(2026, 10, 12) + tick++).toISOString();
  const content = createMindContent(db, now, (mindId) => index.contentStored(mindId));
  const index = createMindIndex({ db, now, content, ...listeners });
  const minds = createMinds(db, now);
  return {
    db,
    index,
    type: typing(content),
    newMind: () => minds.create({ title: "", kind: "mind", folderId: null }).id,
  };
}

/**
 * Asks a Library of `size` Minds for their lines, then again with nothing changed, then once more
 * after one Mind was saved, counting the Minds read and the index rows read each time.
 */
async function workOfOneSave(size: number) {
  const dataDir = await createTempDataFolder();
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  onTestFinished(() => db.close());
  migrate(db);
  let tick = 0;
  const now = () => new Date(Date.UTC(2026, 9, 19) + tick++).toISOString();
  const work = { minds: 0, blockRows: 0 };
  const counted = (sql: string, rows: number) => {
    if (sql.includes("mind_blocks")) work.blockRows += rows;
  };
  const watched: Database = {
    exec: (sql) => db.exec(sql),
    run: (sql, params) => db.run(sql, params),
    get<Row>(sql: string, params?: readonly SqlValue[]) {
      const row = db.get<Row>(sql, params);
      counted(sql, row === undefined ? 0 : 1);
      return row;
    },
    all<Row>(sql: string, params?: readonly SqlValue[]) {
      const rows = db.all<Row>(sql, params);
      counted(sql, rows.length);
      return rows;
    },
    transaction: (fn) => db.transaction(fn),
    background: (fn) => db.background(fn),
    close: () => db.close(),
  };
  const content = createMindContent(db, now, (mindId) => index.contentStored(mindId));
  const index = createMindIndex({
    db: watched,
    now,
    content: {
      peek(mindId, look) {
        work.minds += 1;
        return content.peek(mindId, look);
      },
    },
    reportError: (error) => {
      throw error;
    },
  });
  onTestFinished(() => index.close());
  const minds = createMinds(db, now);
  const write = typing(content);
  const ids = Array.from({ length: size }, (_, at) => {
    const { id } = minds.create({ title: "", kind: "mind", folderId: null });
    write(id, `Notes ${at + 1}.`);
    return id;
  });

  index.leadingLines();
  const taken = () => {
    const done = { ...work };
    work.minds = 0;
    work.blockRows = 0;
    return done;
  };
  taken();
  index.leadingLines();
  const unchanged = taken();
  const [first] = ids;
  if (!first) throw new Error("No Mind was made.");
  write(first, "Moorings are let by the year.");
  expect(index.leadingLines().get(first)?.[0]?.text).toBe("Moorings are let by the year.");
  return { unchanged, saved: taken() };
}

describe("tab titles, chart titles, chips, Word parts, equations and Transcript speakers (#5248)", () => {
  const richNoteBlocks = (): JSONContent[] => [
    {
      type: NOTE_TAB_NODE,
      attrs: { id: "tab-appendix", [NOTE_TAB_TITLE_ATTRIBUTE]: "Harbour Appendix" },
    },
    {
      type: "paragraph",
      attrs: { id: "p-intro" },
      content: [{ type: "text", text: "Introductory paragraph about tides." }],
    },
    {
      type: CHART_NODE,
      attrs: { id: "chart-q4", title: "Quarterly Tonnage Chart" },
    },
    {
      type: "paragraph",
      attrs: { id: "chip-alone" },
      content: [{ type: DOCUMENT_CHIP_NODE, attrs: { documentId: "doc-1", name: "BerthCharter" } }],
    },
    {
      type: WORD_BLOCK_NODE,
      attrs: { id: "word-box", kind: "textBox", text: "Exhibit Nine Textbox" },
    },
    {
      type: "paragraph",
      attrs: { id: "word-atom-alone" },
      content: [{ type: WORD_ATOM_NODE, attrs: { kind: "field", text: "FiledSchedule" } }],
    },
    {
      type: "blockMath",
      attrs: { id: "math-block", latex: "\\frac{alpha}{beta} = 42" },
    },
    {
      type: "paragraph",
      attrs: { id: "math-inline" },
      content: [
        { type: "text", text: "Energy" },
        { type: "inlineMath", attrs: { latex: "mc^2 + gamma" } },
      ],
    },
    {
      type: "paragraph",
      attrs: { id: "math-inline-alone" },
      content: [{ type: "inlineMath", attrs: { latex: "delta_z" } }],
    },
    {
      type: NOTE_TAB_NODE,
      attrs: {
        id: "tab-proposed",
        [NOTE_TAB_TITLE_ATTRIBUTE]: "UnacceptedTabWord",
        [PROPOSAL_ATTRIBUTE]: { id: "prop-1", request: "req-1", kind: "insert" },
      },
    },
  ];

  test("Note search finds tab titles, chart titles, standalone chips, Word parts and equations without altering Check or AI text", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    const [mindId, client] = await mindWith(core, richNoteBlocks());

    // Every new searchable kind is found with its exact blockId.
    const hits = async (query: string) =>
      (await core.searchMinds(query)).map((m) => ({ mindId: m.mindId, blockId: m.blockId }));

    expect(await hits("Harbour Appendix")).toEqual([{ mindId, blockId: "tab-appendix" }]);
    expect(await hits("Quarterly Tonnage")).toEqual([{ mindId, blockId: "chart-q4" }]);
    expect(await hits("BerthCharter")).toEqual([{ mindId, blockId: "chip-alone" }]);
    expect(await hits("Exhibit Nine")).toEqual([{ mindId, blockId: "word-box" }]);
    expect(await hits("FiledSchedule")).toEqual([{ mindId, blockId: "word-atom-alone" }]);
    expect(await hits("alpha")).toEqual([{ mindId, blockId: "math-block" }]);
    expect(await hits("gamma")).toEqual([{ mindId, blockId: "math-inline" }]);
    expect(await hits("delta_z")).toEqual([{ mindId, blockId: "math-inline-alone" }]);
    // Unaccepted proposals are never indexed.
    expect(await hits("UnacceptedTabWord")).toEqual([]);

    // Tab title is NOT used as Home's preview line under the Note's name.
    await core.renameMind(mindId, "Harbour review");
    const snippet = (await core.listMindSnippets()).find((m) => m.mindId === mindId);
    expect(snippet?.text).toBe("Introductory paragraph about tides.");

    // Check and AI context text on this exact Note are completely unchanged by search indexing.
    const topElements = client.doc
      .getXmlFragment(MIND_CONTENT_FIELD)
      .toArray()
      .filter((each): each is Y.XmlElement => each instanceof Y.XmlElement);
    const byId = new Map(
      topElements.map((el) => [String(el.getAttribute(BLOCK_ID_ATTRIBUTE)), el]),
    );

    // `blockText` and `plainText` remain untouched for all non-prose/Check/AI callers.
    expect(blockText(byId.get("tab-appendix") as Y.XmlElement)).toBe("");
    expect(blockText(byId.get("chart-q4") as Y.XmlElement)).toBe("");
    expect(blockText(byId.get("chip-alone") as Y.XmlElement)).toBe("");
    expect(blockText(byId.get("word-box") as Y.XmlElement)).toBe("");
    expect(blockText(byId.get("word-atom-alone") as Y.XmlElement)).toBe("");
    expect(blockText(byId.get("math-block") as Y.XmlElement)).toBe("");
    expect(blockText(byId.get("math-inline") as Y.XmlElement)).toBe("Energy");
    expect(blockText(byId.get("math-inline-alone") as Y.XmlElement)).toBe("");
    expect(plainText(byId.get("math-inline") as Y.XmlElement)).toBe("Energy");

    // Check's own readers (`readTextOf`, `plainWords`) and AI context (`elementMarkdown`).
    expect(readTextOf(byId.get("p-intro") as Y.XmlElement).text).toBe(
      "Introductory paragraph about tides.",
    );
    expect(plainWords(byId.get("math-inline") as Y.XmlElement)).toBe("Energy");
    expect(elementMarkdown(byId.get("p-intro") as Y.XmlElement)).toBe(
      "Introductory paragraph about tides.",
    );
    expect(elementMarkdown(byId.get("math-block") as Y.XmlElement)).toBe(
      "$$\n\\frac{alpha}{beta} = 42\n$$",
    );
    expect(elementMarkdown(byId.get("chip-alone") as Y.XmlElement)).toBe("BerthCharter");
    expect(elementMarkdown(byId.get("word-box") as Y.XmlElement)).toBe("Exhibit Nine Textbox");

    core.close();
  });

  test("upgrading an existing Library re-indexes Notes from mind_block_reads.version without re-reading Documents", async () => {
    const dataDir = await createTempDataFolder();
    const first = startCore(dataDir);
    const [mindId] = await mindWith(first, richNoteBlocks());
    const folder = await createSourceFolder();
    const [doc] = (await addAndProcess(first, [
      await writeSourceFile(folder, "Report.txt", "Annual total was 1,200 dollars.\n"),
    ])) as [Document];
    first.close();

    // Simulate a pre-upgrade Library: mind_block_reads at version 1 with missing new blocks.
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    try {
      db.run("UPDATE mind_block_reads SET version = 1 WHERE mind_id = ?", [mindId]);
      db.run(
        "DELETE FROM mind_blocks WHERE mind_id = ? AND block_id IN ('tab-appendix', 'chart-q4', 'math-block')",
        [mindId],
      );
      db.run("UPDATE documents SET keywords_version = ? WHERE id = ?", [
        BigInt(KEYWORDS_INDEX_VERSION - 1),
        doc.id,
      ]);
    } finally {
      db.close();
    }

    const second = startCore(dataDir);
    const docStatuses: string[] = [];
    second.on("document.status", (d) => docStatuses.push(d.status));

    // Immediate Note search upgrades the Note index to MIND_INDEX_VERSION without touching Documents.
    expect((await second.searchMinds("Harbour Appendix")).map((m) => m.blockId)).toEqual([
      "tab-appendix",
    ]);
    expect((await second.searchMinds("Quarterly Tonnage")).map((m) => m.blockId)).toEqual([
      "chart-q4",
    ]);
    expect((await second.searchMinds("alpha")).map((m) => m.blockId)).toEqual(["math-block"]);
    expect(
      queryDatabase<{ version: number }>(
        dataDir,
        "SELECT version FROM mind_block_reads WHERE mind_id = ? AND deleted_at IS NULL",
        [mindId],
      ),
    ).toEqual([{ version: MIND_INDEX_VERSION }]);
    expect(docStatuses).toEqual([]);

    // Document keyword upgrade runs without reading the file again.
    second.upgradeKeywordIndex();
    await vi.waitFor(
      () =>
        expect(
          queryDatabase<{ processing_version: number; keywords_version: number }>(
            dataDir,
            "SELECT processing_version, keywords_version FROM documents WHERE id = ?",
            [doc.id],
          ),
        ).toEqual([
          { processing_version: PROCESSING_VERSION, keywords_version: KEYWORDS_INDEX_VERSION },
        ]),
      { timeout: 15_000 },
    );
    expect(docStatuses).toEqual([]);
    second.close();
  });

  test("a partly typed number finds a Note and a Document", async () => {
    const core = startCore(await createTempDataFolder());
    const source = await createSourceFolder();
    const [doc] = await addAndProcess(core, [
      await writeSourceFile(source, "Report.txt", "Revenue was 1,200 dollars.\n"),
    ]);
    if (!doc) throw new Error("No Document");
    const [id] = await mindWith(core, [note("Revenue was 1,200 dollars.")]);
    try {
      const found = {
        document: (await core.searchDocumentText("1,2")).some((m) => m.documentId === doc.id),
        note: (await core.searchMinds("1,2")).some((m) => m.mindId === id),
      };
      expect(found).toEqual({ document: true, note: true });
    } finally {
      core.close();
    }
  });

  test("Transcript speaker names are searchable, update immediately on rename, keep passages.text untouched, and upgrade without re-reading", async () => {
    const vtt = [
      "WEBVTT",
      "",
      "00:00:05.000 --> 00:00:09.000",
      "<v Speaker 1>We should inspect the Rotterdam locks tomorrow.",
      "",
      "00:00:12.000 --> 00:00:16.000",
      "<v Speaker 2>Agreed, the harbour schedule is clear.",
      "",
    ].join("\n");
    const dataDir = await createTempDataFolder();
    const sources = await createSourceFolder();
    const vttPath = await writeSourceFile(sources, "HarbourCall.vtt", vtt);
    const core = startCore(dataDir);
    const [transcript] = (await addAndProcess(core, [vttPath])) as [Document];

    const passagesBefore = queryDatabase<{ text: string }>(
      dataDir,
      "SELECT text FROM passages WHERE document_id = ? AND deleted_at IS NULL ORDER BY position",
      [transcript.id],
    );

    // Unnamed "Speaker 1" is not a User-given name, so naming Speaker 1 indexes Dr. Lindqvist.
    await core.setTranscriptSpeakers({
      documentId: transcript.id,
      speakers: {
        labels: { "Speaker 1": "Dr. Lindqvist" },
        lines: {},
      },
    });

    const foundText = await core.searchDocumentText("Lindqvist");
    expect(foundText).toHaveLength(1);
    expect(foundText[0]).toMatchObject({
      documentId: transcript.id,
      atMs: 5000,
    });
    expect(foundText[0]?.excerpt).toContain("Dr. Lindqvist:");
    expect(marked(foundText[0] as DocumentTextMatch)).toEqual(["Lindqvist"]);
    expect(
      (await core.searchPassages("Lindqvist", { mode: "keyword" })).map((p) => p.documentId),
    ).toEqual([transcript.id]);

    // passages.text is untouched.
    expect(
      queryDatabase<{ text: string }>(
        dataDir,
        "SELECT text FROM passages WHERE document_id = ? AND deleted_at IS NULL ORDER BY position",
        [transcript.id],
      ),
    ).toEqual(passagesBefore);

    // Renaming immediately drops the old name and indexes the new one.
    await core.setTranscriptSpeakers({
      documentId: transcript.id,
      speakers: {
        labels: { "Speaker 1": "Ms. Sato" },
        lines: {},
      },
    });
    expect(await core.searchDocumentText("Lindqvist")).toEqual([]);
    expect(await core.searchPassages("Lindqvist", { mode: "keyword" })).toEqual([]);
    const renamed = await core.searchDocumentText("Sato");
    expect(renamed).toHaveLength(1);
    expect(renamed[0]?.atMs).toBe(5000);
    expect(marked(renamed[0] as DocumentTextMatch)).toEqual(["Sato"]);
    core.close();

    // Upgrading a pre-47 Transcript indexes its User-given speaker names without re-reading the file.
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    try {
      db.run("UPDATE documents SET keywords_version = ? WHERE id = ?", [
        BigInt(KEYWORDS_INDEX_VERSION - 1),
        transcript.id,
      ]);
      for (const { seq, text } of db.all<{ seq: number; text: string }>(
        "SELECT seq, text FROM passages WHERE document_id = ? AND deleted_at IS NULL",
        [transcript.id],
      )) {
        db.run("DELETE FROM passages_fts WHERE rowid = ?", [BigInt(seq)]);
        db.run("DELETE FROM passages_own_fts WHERE rowid = ?", [BigInt(seq)]);
        db.run("INSERT INTO passages_fts (rowid, text) VALUES (?, ?)", [BigInt(seq), text]);
        db.run("INSERT INTO passages_own_fts (rowid, text) VALUES (?, ?)", [BigInt(seq), text]);
      }
    } finally {
      db.close();
    }

    const upgraded = startCore(dataDir);
    const statuses: string[] = [];
    upgraded.on("document.status", (d) => statuses.push(d.status));
    expect(await upgraded.searchDocumentText("Sato")).toEqual([]);
    upgraded.upgradeKeywordIndex();
    await vi.waitFor(
      async () => {
        expect(await upgraded.searchDocumentText("Sato")).toHaveLength(1);
      },
      { timeout: 15_000 },
    );
    expect(statuses).toEqual([]);
    expect(
      queryDatabase<{ processing_version: number; keywords_version: number }>(
        dataDir,
        "SELECT processing_version, keywords_version FROM documents WHERE id = ?",
        [transcript.id],
      ),
    ).toEqual([
      { processing_version: PROCESSING_VERSION, keywords_version: KEYWORDS_INDEX_VERSION },
    ]);
    upgraded.close();
  });

  test("speaker names set while a long Transcript is still being read are searchable as soon as it finishes, and numeric speaker names match", async () => {
    const cues: string[] = ["WEBVTT", ""];
    const padding = "The vessel inspection at the north quay proceeded on schedule. ".repeat(15);
    for (let i = 0; i < 260; i++) {
      const startSec = i * 5;
      const endSec = startSec + 4;
      const fmt = (sec: number) => {
        const h = String(Math.floor(sec / 3600)).padStart(2, "0");
        const m = String(Math.floor((sec % 3600) / 60)).padStart(2, "0");
        const s = String(sec % 60).padStart(2, "0");
        return `${h}:${m}:${s}.000`;
      };
      cues.push(
        `${fmt(startSec)} --> ${fmt(endSec)}`,
        `<v ${i === 0 ? "Speaker 1" : "Speaker 2"}>Line ${i + 1}: ${padding}`,
        "",
      );
    }
    const dataDir = await createTempDataFolder();
    const sources = await createSourceFolder();
    const longVtt = await writeSourceFile(sources, "LongHarbourCall.vtt", cues.join("\n"));
    const numericDoc = await writeSourceFile(
      sources,
      "BigFigure.txt",
      "Total capital was 1,200,000 dollars this quarter.\n",
    );
    const core = startCore(dataDir);
    onTestFinished(() => core.close());

    // Add the long Transcript (>250 Units so it takes the staged path) and name Speaker 1 immediately,
    // before reading finishes.
    const { documents } = await core.addDocuments([longVtt]);
    const transcript = documents[0];
    if (!transcript) throw new Error("No Transcript added");
    await core.setTranscriptSpeakers({
      documentId: transcript.id,
      speakers: {
        labels: { "Speaker 1": "Alex 1200" },
        lines: {},
      },
    });
    await waitForProcessing(core, [transcript.id], 60_000);
    const pageRows = queryDatabase<{ count: number }>(
      dataDir,
      "SELECT count(*) AS count FROM document_pages WHERE document_id = ? AND deleted_at IS NULL",
      [transcript.id],
    )[0]?.count;
    expect(pageRows ?? 0).toBeGreaterThan(250);
    await addAndProcess(core, [numericDoc]);

    // First save must already index "Alex 1200" without calling setTranscriptSpeakers a second time.
    const byName = await core.searchDocumentText("Alex");
    expect(byName).toHaveLength(1);
    expect(byName[0]).toMatchObject({ documentId: transcript.id, atMs: 0 });
    expect(byName[0]?.excerpt).toContain("Alex 1200:");
    expect(
      (await core.searchPassages("Alex", { mode: "keyword" })).map((p) => p.documentId),
    ).toContain(transcript.id);

    // Numeric speaker name matches "1200" and "1,200", while still rejecting "1,200,000".
    const byNumber = await core.searchDocumentText("1200");
    expect(byNumber.map((m) => m.documentId)).toEqual([transcript.id]);
    expect(byNumber[0]?.excerpt).toContain("Alex 1200:");
    expect(marked(byNumber[0] as DocumentTextMatch)).toEqual(["1200"]);

    const byCommaNumber = await core.searchDocumentText("1,200");
    expect(byCommaNumber.map((m) => m.documentId)).toEqual([transcript.id]);
  }, 60_000);

  test("speakers changed A -> B -> A mid-staging are still repaired and searchable", async () => {
    const cues: string[] = ["WEBVTT", ""];
    const padding = "The vessel inspection at the north quay proceeded on schedule. ".repeat(15);
    for (let i = 0; i < 520; i++) {
      const startSec = i * 5;
      const endSec = startSec + 4;
      const fmt = (sec: number) => {
        const h = String(Math.floor(sec / 3600)).padStart(2, "0");
        const m = String(Math.floor((sec % 3600) / 60)).padStart(2, "0");
        const s = String(sec % 60).padStart(2, "0");
        return `${h}:${m}:${s}.000`;
      };
      cues.push(
        `${fmt(startSec)} --> ${fmt(endSec)}`,
        `<v ${i === 0 ? "Speaker 1" : "Speaker 2"}>Line ${i + 1}: ${padding}`,
        "",
      );
    }
    const dataDir = await createTempDataFolder();
    const sources = await createSourceFolder();
    const longVtt = await writeSourceFile(sources, "MidStageFlip.vtt", cues.join("\n"));
    const core = startCore(dataDir);
    onTestFinished(() => core.close());

    const { documents } = await core.addDocuments([longVtt]);
    const transcript = documents[0];
    if (!transcript) throw new Error("No Transcript added");
    await core.setTranscriptSpeakers({
      documentId: transcript.id,
      speakers: { labels: { "Speaker 1": "Dr. Lindqvist" }, lines: {} },
    });

    const readyPromise = waitForProcessing(core, [transcript.id], 60_000);
    let caughtMidStaging = false;
    await new Promise<void>((resolve, reject) => {
      const deadline = Date.now() + 30_000;
      const probe = () => {
        try {
          const doc = queryDatabase<{ processing_version: number; status: string }>(
            dataDir,
            "SELECT processing_version, status FROM documents WHERE id = ?",
            [transcript.id],
          )[0];
          const passages = queryDatabase<{ count: number }>(
            dataDir,
            "SELECT count(*) AS count FROM passages WHERE document_id = ? AND deleted_at IS NULL",
            [transcript.id],
          )[0]?.count;
          if (doc?.processing_version === 0 && (passages ?? 0) > 0) {
            caughtMidStaging = true;
            resolve();
            return;
          }
          if (doc?.status === "ready" || Date.now() > deadline) {
            resolve();
            return;
          }
          setImmediate(probe);
        } catch (error) {
          reject(error);
        }
      };
      setImmediate(probe);
    });
    expect(caughtMidStaging).toBe(true);

    // Flip A -> B -> A while staging is active.
    await core.setTranscriptSpeakers({
      documentId: transcript.id,
      speakers: { labels: { "Speaker 1": "Ms. Sato" }, lines: {} },
    });
    await core.setTranscriptSpeakers({
      documentId: transcript.id,
      speakers: { labels: { "Speaker 1": "Dr. Lindqvist" }, lines: {} },
    });

    await readyPromise;
    await vi.waitFor(
      async () => {
        const found = await core.searchDocumentText("Lindqvist");
        expect(found.map((m) => m.documentId)).toEqual([transcript.id]);
      },
      { timeout: 15_000 },
    );
  }, 60_000);

  test("upgradeKeywordIndex picks up a Document marked stale while another upgrade is already running", async () => {
    const dataDir = await createTempDataFolder();
    const sources = await createSourceFolder();
    const doc1Path = await writeSourceFile(
      sources,
      "First.txt",
      "The first vessel departed at dawn.\n".repeat(40),
    );
    const doc2Path = await writeSourceFile(
      sources,
      "Second.vtt",
      [
        "WEBVTT",
        "",
        "00:00:05.000 --> 00:00:09.000",
        "<v Speaker 1>The second vessel arrived at dusk.",
        "",
      ].join("\n"),
    );
    const first = startCore(dataDir);
    const [doc1, doc2] = (await addAndProcess(first, [doc1Path, doc2Path])) as [Document, Document];
    await first.setTranscriptSpeakers({
      documentId: doc2.id,
      speakers: { labels: { "Speaker 1": "Dr. Lindqvist" }, lines: {} },
    });
    first.close();

    // Mark only doc1 stale before starting the upgrade run.
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    try {
      db.run("UPDATE documents SET keywords_version = ? WHERE id = ?", [
        BigInt(KEYWORDS_INDEX_VERSION - 1),
        doc1.id,
      ]);
    } finally {
      db.close();
    }

    const second = startCore(dataDir);
    onTestFinished(() => second.close());

    // Start the upgrade (snapshots only doc1 into its queue).
    second.upgradeKeywordIndex();

    // While doc1's off-thread upgrade is in flight, mark doc2 stale (with its speaker stripped
    // from FTS) and ask for another upgrade.
    const db2 = openDatabase(join(dataDir, DATABASE_FILE));
    try {
      db2.run("UPDATE documents SET keywords_version = ? WHERE id = ?", [
        BigInt(KEYWORDS_INDEX_VERSION - 1),
        doc2.id,
      ]);
      for (const { seq, text } of db2.all<{ seq: number; text: string }>(
        "SELECT seq, text FROM passages WHERE document_id = ? AND deleted_at IS NULL",
        [doc2.id],
      )) {
        db2.run("DELETE FROM passages_fts WHERE rowid = ?", [BigInt(seq)]);
        db2.run("DELETE FROM passages_own_fts WHERE rowid = ?", [BigInt(seq)]);
        db2.run("INSERT INTO passages_fts (rowid, text) VALUES (?, ?)", [BigInt(seq), text]);
        db2.run("INSERT INTO passages_own_fts (rowid, text) VALUES (?, ?)", [BigInt(seq), text]);
      }
    } finally {
      db2.close();
    }
    second.upgradeKeywordIndex();

    await vi.waitFor(
      async () => {
        const versions = queryDatabase<{ id: string; keywords_version: number }>(
          dataDir,
          "SELECT id, keywords_version FROM documents WHERE id IN (?, ?)",
          [doc1.id, doc2.id],
        );
        expect(versions.every((r) => r.keywords_version >= KEYWORDS_INDEX_VERSION)).toBe(true);
        expect((await second.searchDocumentText("Lindqvist")).map((m) => m.documentId)).toEqual([
          doc2.id,
        ]);
      },
      { timeout: 15_000 },
    );
  }, 60_000);
});
