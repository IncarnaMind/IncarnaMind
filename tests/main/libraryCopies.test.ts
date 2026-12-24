import { closeSync, openSync, statSync, writeSync } from "node:fs";
import { chmod, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { DATABASE_FILE } from "../../src/core";
import { migrate, migrations, openDatabase } from "../../src/core/storage";
import { restoreLibraryCopy } from "../../src/main/libraryAside";
import {
  COPIES_FOLDER,
  libraryCopiesIn,
  libraryCopyPath,
  makeLibraryCopy,
  newestGoodCopy,
} from "../../src/main/libraryCopyFiles";
import { createLibraryCopiesAdapter } from "../../src/main/libraryCopyStore";
import { migrateOffThread } from "../../src/main/storageStart";
import { createTempDataFolder, startCore } from "../helpers/core";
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

describe("restoring a copy", () => {
  it("keeps what is there now in Old data, with the files the next start clears, and the copy where it is", async () => {
    const dataDir = await library("Harbour");
    makeLibraryCopy(dataDir, { now: new Date("2026-12-23T18:40:12Z") });
    const [copy] = libraryCopiesIn(dataDir);
    if (!copy) throw new Error("No copy.");
    const core = startCore(dataDir);
    await core.createMind({ title: "Written since" });
    const made = await core.createSkill({
      name: "handover",
      description: "The sections of a handover.",
      steps: "- **Keys**\n- **Berths**",
    });
    if (!made.ok) throw new Error("The template wasn't made.");
    await core.close();
    const template = join("skills", made.skill.id, "SKILL.md");
    const written = await readFile(join(dataDir, template), "utf8");
    const since = [
      join("Kept decks", "deck", "original.pptx"),
      join("Word imports", "report.docx"),
      join("Cited pages", "page.png"),
      join("Cited page slices", "page", "1.png"),
      join("Web pages", "pictures", "berth.png"),
      join("Web pages", "looks", "berth.pdf"),
    ];
    for (const file of since) {
      await mkdir(join(dataDir, file, ".."), { recursive: true });
      await writeFile(join(dataDir, file), file);
    }

    const aside = restoreLibraryCopy(dataDir, copy, new Date("2026-12-24T10:00:00Z"));

    expect(aside).toBe(join(dataDir, "Old data 2026-12-24"));
    expect(libraryCopiesIn(dataDir)).toEqual([copy]);
    expect(await titles(dataDir)).toEqual(["Harbour"]);
    for (const file of since) expect(await readFile(join(aside, file), "utf8")).toBe(file);
    expect(await readFile(join(aside, template), "utf8")).toBe(written);
    expect(await titles(aside)).toEqual(["Harbour", "Written since"]);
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
