/**
 * What the database still holds of something deleted permanently: no name, first words or quote,
 * unless a Note that is still there cites it. The words left in the free space of a search index or
 * of the file itself, until they are written over, aren't looked for.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, test } from "vitest";
import { type CitationAttributes, type Core, DATABASE_FILE } from "../../src/core";
import { FAKE_LINES } from "../../src/core/transcription/fake";
import { setupCoreWithFiles, waitTurnEnded } from "../helpers/conversationFiles";
import { createTempDataFolder, manualClock, startCore } from "../helpers/core";
import {
  addAndProcess,
  createSourceFolder,
  linkAndProcess,
  writeSourceFile,
} from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, writeMind } from "../helpers/minds";
import { recordedMeeting, stoppedMeeting } from "../helpers/transcription";

/** Where in the database a word is: `table.column`, or `table` for a word a search index finds. */
function placesOf(dataDir: string, word: RegExp): string[] {
  const db = new DatabaseSync(join(dataDir, DATABASE_FILE), { readOnly: false });
  try {
    const found = new Set<string>();
    const tables = db.prepare("SELECT name, sql FROM sqlite_schema WHERE type = 'table'").all() as {
      name: string;
      sql: string;
    }[];
    for (const { name, sql } of tables) {
      if (name.includes("_fts_")) continue;
      if (/USING fts5/i.test(sql)) {
        db.exec(`CREATE VIRTUAL TABLE temp.words_${name} USING fts5vocab(main, ${name}, row)`);
        const terms = db.prepare(`SELECT term FROM temp.words_${name}`).all();
        if (terms.some((row) => word.test(String(row.term)))) found.add(name);
        continue;
      }
      const rows = db.prepare(`SELECT * FROM "${name}"`);
      rows.setReadBigInts(true);
      for (const row of rows.all())
        for (const [column, value] of Object.entries(row)) {
          const text = value instanceof Uint8Array ? Buffer.from(value).toString("latin1") : value;
          if (typeof text === "string" && word.test(text)) found.add(`${name}.${column}`);
        }
    }
    return [...found].sort();
  } finally {
    db.close();
  }
}

const deleteForGood = async (core: Core) => {
  const deleted = await core.listDeleted();
  await core.deletePermanently(deleted.map(({ kind, id }) => ({ kind, id })));
};

const run = (dataDir: string, sql: string) => {
  const db = new DatabaseSync(join(dataDir, DATABASE_FILE));
  db.exec(sql);
  db.close();
};

describe("What was deleted permanently", { timeout: 60_000 }, () => {
  // protects=a Note, Document, Folder or Tag deleted for good leaves neither its name nor its words; fails_when=a title, first words, a file's name or a row of the name search stays
  test("leaves no name and no words, of Notes, a Document and a Folder", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    const kept = await core.createMind({ title: "Ferry" });
    const untitled = await core.createMind({});
    const client = await connectToMind(core, untitled.id);
    writeMind(client, [note("Zebra crossing at the harbour."), note("Zebra stripes fade.")]);
    await client.settled();
    await core.closeMind(untitled.id);
    const titled = await core.createMind({ title: "Zebra notes" });
    const folder = await core.createLibraryGroup({ name: "Zebra", description: "All zebra." });
    const path = await writeSourceFile(
      await createSourceFolder(),
      "zebra.md",
      "# Zebra count\n\nForty-one zebra.\n",
    );
    const [document] = await addAndProcess(core, [path]);

    await core.deleteMind(untitled.id);
    await core.deleteMind(titled.id);
    await core.deleteDocument(document?.id ?? "");
    await core.deleteLibraryGroup(folder.id);
    expect((await core.listDeleted()).map((item) => item.name).sort()).toEqual([
      "Zebra",
      "Zebra crossing at the harbour",
      "Zebra notes",
      "zebra",
    ]);
    await deleteForGood(core);

    expect((await core.getLibrary()).deletedGroups.map((group) => group.name)).toEqual([
      "Deleted Folder",
    ]);
    await core.close();
    expect(placesOf(dataDir, /zebra/i)).toEqual([]);
    expect(placesOf(dataDir, /ferry/i)).toEqual(["minds.title"]);
    expect(kept.title).toBe("Ferry");
    expect(await readFile(path, "utf8")).toContain("Forty-one zebra.");
  });

  // protects=what earlier versions deleted for good loses its name too; fails_when=only what is deleted from now on is cleared
  test("by an earlier version loses its name at the next start", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    await core.deleteMind((await core.createMind({ title: "Plain" })).id);
    await core.deleteLibraryGroup(
      (await core.createLibraryGroup({ name: "Plain", description: "" })).id,
    );
    await deleteForGood(core);
    await core.close();
    run(
      dataDir,
      "UPDATE minds SET title = 'Zebra', auto_title = 'Zebra'; UPDATE library_groups SET name = 'Zebra'",
    );

    await startCore(dataDir).close();

    expect(placesOf(dataDir, /zebra/i)).toEqual([]);
  });

  // protects=a surviving Note's Citation still says which Document it quotes; fails_when=the name goes while the text it quotes stays, or stays once the Note is gone too
  test("keeps its name while a Note that is still there cites it, and loses it with the Note", async () => {
    const dataDir = await createTempDataFolder();
    const clock = manualClock();
    const core = startCore(dataDir, { now: clock.now });
    const [document] = await addAndProcess(core, [
      await writeSourceFile(await createSourceFolder(), "zebra.md", "Forty-one zebra.\n"),
    ]);
    if (!document) throw new Error("Nothing was added.");
    const mind = await core.createMind({ title: "Count" });
    const client = await connectToMind(core, mind.id);
    const cited = note("Forty-one.");
    const citation: CitationAttributes = {
      documentId: document.id,
      documentName: document.name,
      contentHash: document.contentHash,
      passageId: "passage",
      pageFrom: 1,
      pageTo: 1,
      location: null,
      quote: "Forty-one zebra.",
      check: "found",
      checkReason: null,
    };
    cited.content?.push({ type: "citation", attrs: citation });
    writeMind(client, [cited]);
    await client.settled();
    await core.closeMind(mind.id);

    clock.advance(1000);
    await core.deleteDocument(document.id);
    await deleteForGood(core);
    expect(placesOf(dataDir, /zebra/i)).toContain("documents.name");

    clock.advance(1000);
    await core.deleteMind(mind.id);
    await deleteForGood(core);
    await core.close();
    await startCore(dataDir, { now: clock.now }).close();
    expect(placesOf(dataDir, /zebra/i)).toEqual([]);
  });

  // protects=a file of a Linked folder the User took out of the Library stays out; fails_when=clearing its name brings it back at the next look at the folder
  test("in a Linked folder stays out of the Library", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    const folder = await createSourceFolder();
    await writeSourceFile(folder, "zebra.md", "Forty-one zebra.\n");
    await writeSourceFile(folder, "ferry.md", "The ferry leaves at nine.\n");
    const documents = await linkAndProcess(core, folder);
    await core.deleteDocument(documents.find((each) => each.name === "zebra")?.id ?? "");
    await deleteForGood(core);
    await core.close();
    expect(placesOf(dataDir, /zebra/i)).toEqual(["documents.relative_path"]);

    const again = startCore(dataDir);
    await writeSourceFile(folder, "tides.md", "Spring tides.\n");
    await expect
      .poll(async () => (await again.listDocuments()).map((each) => each.name).sort(), {
        timeout: 20_000,
      })
      .toEqual(["ferry", "tides"]);
    await again.close();
  });

  // protects=a Meeting goes whole: its Note's title, its Transcript's name and lines; fails_when=the Transcript's file name or first line stays in the database
  test("leaves nothing of a Meeting", async () => {
    const { core, dataDir, meeting } = await recordedMeeting("en");
    await stoppedMeeting(core, dataDir, meeting.id);
    await core.renameMind(meeting.mindId, "Zebra");
    await core.deleteMind(meeting.mindId);
    await deleteForGood(core);
    await core.close();
    const said = FAKE_LINES.map((line) => line.slice(0, 14)).join("|");
    expect(placesOf(dataDir, new RegExp(`zebra|${said}|Transcripts/`, "i"))).toEqual([]);
  });

  // protects=a Note's conversation goes with it; fails_when=what was asked, answered or its title stays
  test("leaves nothing of its conversations", async () => {
    const { core, dataDir, events, pairing } = await setupCoreWithFiles(async () => ({
      kind: "finished",
      reply: "The zebra count is forty-one.",
    }));
    const mind = await core.createMind({ title: "Zebra" });
    const start = await core.askInNote({
      mindId: mind.id,
      pairingId: pairing.id,
      words: "How many zebra?",
    });
    const { conversationId } = await waitTurnEnded(core, start, events);
    await core.renameNoteConversation(conversationId, "Zebra talk");
    await core.deleteMind(mind.id);
    await deleteForGood(core);
    await core.close();
    expect(placesOf(dataDir, /zebra/i)).toEqual([]);
  });
});
