import { closeSync, openSync, statSync, writeSync } from "node:fs";
import { chmod, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { DATABASE_FILE } from "../../src/core";
import { EXAMPLE_SETS } from "../../src/core/exampleSets";
import { migrate, migrations, openDatabase } from "../../src/core/storage";
import { LIBRARY_ENTRIES, restoreLibraryCopy } from "../../src/main/libraryAside";
import {
  COPIES_FOLDER,
  libraryCopiesIn,
  libraryCopyPath,
  makeLibraryCopy,
  newestGoodCopy,
  removeLibraryCopies,
} from "../../src/main/libraryCopyFiles";
import { createLibraryCopiesAdapter } from "../../src/main/libraryCopyStore";
import { SECRETS_FILE } from "../../src/main/secretsFile";
import { migrateOffThread } from "../../src/main/storageStart";
import { createTempDataFolder, manualClock, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, writeMind } from "../helpers/minds";

const quiet = { info() {}, warn() {}, error() {} };
const MODE = process.platform === "win32" ? 0 : 0o777;
/** The last migration v0.1.0-alpha.10 shipped. */
const ALPHA_10 = 211;

async function library(...titles: string[]): Promise<string> {
  const dataDir = await createTempDataFolder();
  const core = startCore(dataDir);
  for (const title of titles) {
    const mind = await core.createMind({ title });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [
      note(`The ${title} report was filed on 3 March. The ${title} keeper signed it.`),
    ]);
    await core.closeMind(mind.id);
  }
  await core.close();
  return dataDir;
}

const titles = async (dataDir: string) => {
  const core = startCore(dataDir);
  try {
    return (await core.listMinds()).map((mind) => mind.title).sort();
  } finally {
    await core.close();
  }
};

function damage(file: string, table: string): void {
  const db = new DatabaseSync(file, { readOnly: true });
  const root = Number(
    db.prepare("SELECT rootpage FROM sqlite_schema WHERE name = ?").get(table)?.rootpage,
  );
  const size = Number(db.prepare("PRAGMA page_size").get()?.page_size);
  db.close();
  const handle = openSync(file, "r+");
  writeSync(handle, Buffer.alloc(size, 7), 0, size, (root - 1) * size);
  closeSync(handle);
}

describe("a copy of the Library's database", () => {
  it("keeps deleted keyword-index bytes in the next copy while search no longer finds them", async () => {
    const dataDir = await createTempDataFolder();
    const source = await createSourceFolder();
    const core = startCore(dataDir);
    const [document] = await addAndProcess(core, [
      await writeSourceFile(source, "report.md", "xenolithquartz is a made-up Document word."),
    ]);
    if (!document) throw new Error("The Document was not added.");
    expect((await core.searchPassages("xenolithquartz")).length).toBeGreaterThan(0);
    await core.deleteDocument(document.id);
    await core.deletePermanently([{ kind: "document", id: document.id }]);
    expect(await core.searchPassages("xenolithquartz")).toEqual([]);
    await core.close();
    expect((await readFile(join(dataDir, DATABASE_FILE))).includes("xenolithquartz")).toBe(true);
    expect(makeLibraryCopy(dataDir).outcome).toBe("made");
    const [copy] = libraryCopiesIn(dataDir);
    if (!copy) throw new Error("No copy.");
    const bytes = await readFile(libraryCopyPath(dataDir, copy));
    expect(bytes.includes("xenolithquartz")).toBe(true);
    const db = new DatabaseSync(libraryCopyPath(dataDir, copy), { readOnly: true });
    try {
      const rows = db.prepare("SELECT block FROM passages_fts_data").all();
      expect(
        rows.some(
          ({ block }) =>
            block instanceof Uint8Array && Buffer.from(block).includes("xenolithquartz"),
        ),
      ).toBe(true);
    } finally {
      db.close();
    }
  });
  it("replaces every older copy, including the one from before an update, after a Note is deleted for good", async () => {
    const dataDir = await createTempDataFolder();
    const clock = manualClock();
    const core = startCore(dataDir, {
      now: clock.now,
      libraryCopies: {
        quietMs: 10,
        store: {
          list: async () => libraryCopiesIn(dataDir),
          make: async ({ replacing }) =>
            makeLibraryCopy(dataDir, { now: clock.now(), replacing }).outcome,
          remove: async (ids) => removeLibraryCopies(dataDir, ids),
          newestGood: async () => newestGoodCopy(dataDir),
          changedAt: async () => "2000-01-01T00:00:00.000Z",
        },
      },
    });
    const mind = await core.createMind({ title: "pumicecopyword" });
    expect(makeLibraryCopy(dataDir, { now: clock.now(), beforeUpdate: true }).outcome).toBe("made");
    expect(makeLibraryCopy(dataDir, { now: clock.now() }).outcome).toBe("made");
    expect(libraryCopiesIn(dataDir)).toHaveLength(2);
    clock.advance(1000);
    await core.deleteMind(mind.id);
    await core.deletePermanently([{ kind: "mind", id: mind.id }]);
    await expect.poll(() => libraryCopiesIn(dataDir).length).toBe(1);
    for (const copy of libraryCopiesIn(dataDir)) {
      expect((await readFile(libraryCopyPath(dataDir, copy))).includes("pumicecopyword")).toBe(
        false,
      );
      expect(copy.beforeUpdate).toBe(false);
    }
    await core.close();
  });

  it("after expiry removes copies older than seven days once a newer copy exists", async () => {
    const dataDir = await createTempDataFolder();
    const clock = manualClock();
    const first = startCore(dataDir, { now: clock.now });
    const mind = await first.createMind({ title: "zirconcopyword" });
    await first.deleteMind(mind.id);
    expect(makeLibraryCopy(dataDir, { now: clock.now(), beforeUpdate: true }).outcome).toBe("made");
    clock.advance(30 * 24 * 60 * 60 * 1000);
    expect(makeLibraryCopy(dataDir, { now: clock.now() }).outcome).toBe("made");
    await first.close();
    clock.advance(2 * 24 * 60 * 60 * 1000);
    const core = startCore(dataDir, {
      now: clock.now,
      libraryCopies: {
        quietMs: 10,
        store: {
          list: async () => libraryCopiesIn(dataDir),
          make: async ({ replacing }) =>
            makeLibraryCopy(dataDir, { now: clock.now(), replacing }).outcome,
          remove: async (ids) => removeLibraryCopies(dataDir, ids),
          newestGood: async () => newestGoodCopy(dataDir),
          changedAt: async () => "2000-01-01T00:00:00.000Z",
        },
      },
    });
    await expect.poll(() => libraryCopiesIn(dataDir).some((copy) => copy.beforeUpdate)).toBe(false);
    expect(libraryCopiesIn(dataDir).length).toBeGreaterThan(0);
    expect(
      libraryCopiesIn(dataDir).every(
        (copy) => clock.now().getTime() - Date.parse(copy.madeAt) < 7 * 24 * 60 * 60 * 1000,
      ),
    ).toBe(true);
    await core.close();
  });
  it("is made while the Library is open, has the database's file rights, and leaves nothing unfinished", async () => {
    const dataDir = await library("Harbour");
    const file = join(dataDir, DATABASE_FILE);
    await chmod(file, 0o600);
    await chmod(dataDir, 0o700);
    await mkdir(join(dataDir, COPIES_FOLDER), { mode: 0o700 });
    await writeFile(join(dataDir, COPIES_FOLDER, "incarnamind-2026-01-01T000000Z.db.part"), "half");
    const core = startCore(dataDir);
    await core.createMind({ title: "Bridge" });

    expect(makeLibraryCopy(dataDir, { now: new Date("2026-12-24T18:40:12Z") })).toEqual({
      outcome: "made",
    });

    await core.close();
    expect(await readdir(join(dataDir, COPIES_FOLDER))).toEqual([
      "incarnamind-2026-12-24T184012Z.db",
    ]);
    const [copy] = libraryCopiesIn(dataDir);
    if (!copy) throw new Error("No copy.");
    expect(copy).toMatchObject({ madeAt: "2026-12-24T18:40:12.000Z", beforeUpdate: false });
    expect((await stat(libraryCopyPath(dataDir, copy))).mode & MODE).toBe(0o600 & MODE);
    expect(statSync(join(dataDir, COPIES_FOLDER)).mode & MODE).toBe(0o700 & MODE);
    await rm(file);
    restoreLibraryCopy(dataDir, copy);
    expect(await titles(dataDir)).toEqual(["Bridge", "Harbour"]);
  });

  it("holds nothing of what was deleted for good before it", async () => {
    const dataDir = await library("Lighthouse", "Bridge");
    const core = startCore(dataDir);
    const mind = (await core.listMinds()).find((each) => each.title === "Lighthouse");
    if (!mind) throw new Error("No Note.");
    await core.deleteMind(mind.id);
    await core.deletePermanently([{ kind: "mind", id: mind.id }]);
    await core.close();
    makeLibraryCopy(dataDir);
    const [copy] = libraryCopiesIn(dataDir);
    const bytes = await readFile(libraryCopyPath(dataDir, copy ?? { id: "" }));
    expect(bytes.includes("Bridge keeper signed")).toBe(true);
    expect(bytes.includes("Lighthouse keeper signed")).toBe(false);
  });

  it("isn't made of a damaged database, and the good one there stays", async () => {
    const dataDir = await library("Harbour");
    makeLibraryCopy(dataDir, { now: new Date("2026-12-23T18:40:12Z") });
    damage(join(dataDir, DATABASE_FILE), "mind_updates");

    expect(makeLibraryCopy(dataDir)).toMatchObject({ outcome: "damaged" });

    expect(libraryCopiesIn(dataDir)).toMatchObject([{ madeAt: "2026-12-23T18:40:12.000Z" }]);
    expect(newestGoodCopy(dataDir)).toMatchObject({ madeAt: "2026-12-23T18:40:12.000Z" });
  });

  it("isn't offered when it is damaged itself or a newer version made it", async () => {
    const dataDir = await library("Harbour");
    for (const day of ["21", "22", "23"]) {
      makeLibraryCopy(dataDir, { now: new Date(`2026-12-${day}T18:40:12Z`) });
    }
    const [newest, second] = libraryCopiesIn(dataDir);
    if (!newest || !second) throw new Error("No copies.");
    await writeFile(libraryCopyPath(dataDir, newest), "cut short");
    const db = new DatabaseSync(libraryCopyPath(dataDir, second));
    db.exec("PRAGMA user_version = 99999");
    db.close();
    expect(newestGoodCopy(dataDir)).toMatchObject({ madeAt: "2026-12-21T18:40:12.000Z" });
  });

  it("neither offers an empty copy nor replaces a good copy with an empty database", async () => {
    const dataDir = await library("Harbour");
    expect(makeLibraryCopy(dataDir, { now: new Date("2026-12-23T18:40:12Z") }).outcome).toBe(
      "made",
    );
    const [good] = libraryCopiesIn(dataDir);
    await writeFile(join(dataDir, COPIES_FOLDER, "incarnamind-2026-12-24T184012Z.db"), "");
    expect(newestGoodCopy(dataDir)).toEqual(good);
    await writeFile(join(dataDir, DATABASE_FILE), "");
    expect(makeLibraryCopy(dataDir, { now: new Date("2026-12-25T18:40:12Z") }).outcome).not.toBe(
      "made",
    );
    expect(newestGoodCopy(dataDir)).toEqual(good);
  });

  it("is made and looked for on a worker thread", async () => {
    const dataDir = await library("Harbour");
    const { store } = createLibraryCopiesAdapter(dataDir, quiet);
    expect(await store.newestGood()).toBeNull();
    expect(await store.make({ replacing: false })).toBe("made");
    const [copy] = await store.list();
    expect(await store.newestGood()).toEqual(copy);
    await store.remove([copy?.id ?? ""]);
    expect(await store.list()).toEqual([]);
  });
});

const ID = "6f1c2f0e-3a55-4a1e-9c1b-0d7f4a2b9e10";
const HASH = "5e".repeat(32);
const QUIETLY = { throwIfNoEntry: false } as const;

/** A file of each kind the data folder keeps, named as the core names it. */
const KEPT_SINCE: Readonly<Record<string, string>> = {
  Canvases: `Canvases/5e/${HASH}`,
  "Cited page slices": `Cited page slices/${ID}.png`,
  "Cited pages": `Cited pages/${ID}.png`,
  "Handed files": `Handed files/${ID}/${ID}/file.docx`,
  "Kept decks": `Kept decks/${ID}/${ID}.pptx`,
  Notes: `Notes/${ID}.md`,
  "Own AI conversations": `Own AI conversations/${ID}/report.md`,
  "Saved text": "Saved text/berths.txt",
  Sources: "Sources/berths.pdf",
  Transcripts: "Transcripts/Harbour call.vtt",
  "Web pages": `Web pages/${HASH}.html`,
  "Web pages/looks": `Web pages/looks/${HASH}.pdf`,
  "Web pages/pictures": `Web pages/pictures/${HASH}.png`,
  "Word imports": `Word imports/${HASH}.docx`,
  converted: `converted/${ID}/berths.docx`,
  documents: `documents/${HASH}.pdf`,
  meetings: `meetings/${ID}/microphone-0.wav`,
  skills: `skills/${ID}/SKILL.md`,
};

/** What isn't the User's work, or is no file of one item. */
const NOT_KEPT_SINCE: ReadonlySet<string> = new Set([
  COPIES_FOLDER,
  SECRETS_FILE,
  "conversation-files-dirs.json",
  "deck-proposal-undos",
  "request-traces",
  ...Object.values(EXAMPLE_SETS).flatMap((set) => Object.values(set).map((each) => each.folder)),
]);

describe("restoring a copy", () => {
  it("is tried with a file of everything a data folder keeps", () => {
    expect(
      [...LIBRARY_ENTRIES].filter((name) => !NOT_KEPT_SINCE.has(name) && !KEPT_SINCE[name]),
    ).toEqual([]);
  });

  it("keeps what is there now in Old data, with the files the next start clears, and the copy where it is", async () => {
    const dataDir = await library("Harbour");
    makeLibraryCopy(dataDir, { now: new Date("2026-12-23T18:40:12Z") });
    const [copy] = libraryCopiesIn(dataDir);
    if (!copy) throw new Error("No copy.");
    const core = startCore(dataDir);
    await core.createMind({ title: "Written since" });
    await core.close();
    for (const file of Object.values(KEPT_SINCE)) {
      await mkdir(dirname(join(dataDir, file)), { recursive: true });
      await writeFile(join(dataDir, file), file);
    }

    const aside = restoreLibraryCopy(dataDir, copy, new Date("2026-12-24T10:00:00Z"));

    expect(aside).toBe(join(dataDir, "Old data 2026-12-24"));
    expect(libraryCopiesIn(dataDir)).toEqual([copy]);
    const next = startCore(dataDir);
    expect((await next.listMinds()).map((mind) => mind.title)).toEqual(["Harbour"]);
    // A deletion for good clears again what the start clears, and is waited for.
    const gone = await next.createMind({ title: "Gone" });
    await next.deleteMind(gone.id);
    await next.deletePermanently([{ kind: "mind", id: gone.id }]);
    await next.close();
    const lost = Object.values(KEPT_SINCE).filter(
      (file) => ![dataDir, aside].some((folder) => statSync(join(folder, file), QUIETLY)?.size),
    );
    expect(lost).toEqual([]);
    expect(await titles(aside)).toEqual(["Harbour", "Written since"]);
  });

  it("gives a deleted Note its full time again when a copy comes back", async () => {
    const dataDir = await createTempDataFolder();
    const clock = manualClock();
    const core = startCore(dataDir, { now: clock.now });
    const mind = await core.createMind({ title: "Restored report" });
    await core.deleteMind(mind.id);
    expect(makeLibraryCopy(dataDir).outcome).toBe("made");
    const [copy] = libraryCopiesIn(dataDir);
    if (!copy) throw new Error("No copy.");
    await core.restore([{ kind: "mind", id: mind.id }]);
    await core.close();
    clock.advance(31 * 24 * 60 * 60 * 1000);
    restoreLibraryCopy(dataDir, copy, clock.now());
    const restored = startCore(dataDir, { now: clock.now });
    try {
      expect((await restored.listDeleted()).map((item) => item.id)).toContain(mind.id);
      await restored.restore([{ kind: "mind", id: mind.id }]);
      expect((await restored.listMinds()).map((item) => item.id)).toContain(mind.id);
    } finally {
      await restored.close();
    }
  });

  it("leaves everything as it was when the copy can't be read", async () => {
    const dataDir = await library("Harbour");
    const before = (await readdir(dataDir)).sort();
    expect(() => restoreLibraryCopy(dataDir, { id: "gone.db" })).toThrow();
    expect(await titles(dataDir)).toEqual(["Harbour"]);
    expect((await readdir(dataDir)).filter((name) => !name.startsWith("Old data")).sort()).toEqual(
      before,
    );
  });
});

describe("an update", () => {
  function atVersion(dataDir: string, version: number): void {
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    migrate(
      db,
      migrations.filter((migration) => migration.version <= version),
    );
    db.run(
      `INSERT INTO minds (id, title, created_at, updated_at) VALUES
         ('6f1c2f0e-3a55-4a1e-9c1b-0d7f4a2b9e10', 'Harbour', '2026-12-01', '2026-12-01')`,
    );
    db.close();
  }

  it.each([
    ["alpha.10", ALPHA_10],
    ["a version before AIs connected", 50],
  ])(
    "copies the database of %s first, and that copy opens in the new version through its migrations",
    async (_from, version) => {
      const older = await createTempDataFolder();
      atVersion(older, version);
      const seen: string[] = [];
      const log = { ...quiet, info: (event: string) => void seen.push(event) };

      await migrateOffThread(older, log, () => undefined);

      expect(seen).toContain("libraryCopy.madeBeforeUpdate");
      const copies = libraryCopiesIn(older);
      expect(copies).toMatchObject([{ beforeUpdate: true }]);
      const [copy] = copies;
      if (!copy) throw new Error("No copy.");
      const inside = new DatabaseSync(libraryCopyPath(older, copy), { readOnly: true });
      expect(inside.prepare("PRAGMA user_version").get()).toEqual({ user_version: version });
      inside.close();

      restoreLibraryCopy(older, copy);
      await expect(migrateOffThread(older, quiet, () => undefined)).resolves.toBe("migrated");
      expect(await titles(older)).toEqual(["Harbour"]);
      expect(libraryCopiesIn(older)).toHaveLength(1);
    },
  );

  it("makes none for a new Library, or when the database is current", async () => {
    const dataDir = await createTempDataFolder();
    await migrateOffThread(dataDir, quiet, () => undefined);
    await migrateOffThread(dataDir, quiet, () => undefined);
    expect(libraryCopiesIn(dataDir)).toEqual([]);
  });
});
