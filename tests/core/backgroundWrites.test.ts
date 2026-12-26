/** Writes nobody waits for, while another program holds the database locked (#5195). */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { type Core, DATABASE_FILE } from "../../src/core";
import { heldByAnotherProcess, openDatabase } from "../../src/core/storage";
import { wordImportProgressOf } from "../../src/shared/wordFiles";
import {
  createTempDataFolder,
  queryDatabase,
  startCore,
  watchFoldersForReal,
} from "../helpers/core";
import { shortRests } from "../helpers/fullDisk";
import { lock, standing } from "../helpers/lockedDatabase";
import { connectToMind } from "../helpers/mindClient";
import { note, readMind, writeMind } from "../helpers/minds";
import { paragraph, wordFile } from "../helpers/word";

afterEach(() => vi.restoreAllMocks());

function refused(write: () => unknown): { byLock: boolean; ms: number } {
  const began = performance.now();
  try {
    write();
  } catch (error) {
    return { byLock: heldByAnotherProcess(error), ms: performance.now() - began };
  }
  throw new Error("The write was taken.");
}

// protects=a background write to a locked database is refused after a moment and those after it at once, and a write the User waits for still waits as long as ever; fails_when=each background write holds the app for five seconds, or the User's writes are refused sooner than before
test("a locked database refuses background writes soon, and the User's as late as before", async () => {
  const file = join(await createTempDataFolder(), "kept.db");
  const db = openDatabase(file);
  onTestFinished(() => db.close());
  db.exec("CREATE TABLE kept (word TEXT)");
  const add = (word: string) => db.run("INSERT INTO kept VALUES (?)", [word]);
  const waits = () => db.get<{ timeout: number }>("PRAGMA busy_timeout")?.timeout;
  const asked = waits();

  const free = lock(file);
  const first = refused(() => db.background(() => add("first")));
  const chained = refused(() =>
    db.background(() => {
      expect(refused(() => add("one"))).toMatchObject({ byLock: true });
      db.transaction(() => add("two"));
    }),
  );
  expect(first.byLock).toBe(true);
  expect(first.ms).toBeLessThan(4_000);
  expect(chained.byLock).toBe(true);
  expect(chained.ms).toBeLessThan(400);
  expect(waits()).toBe(asked);
  free();

  const answer = db.background(() =>
    db.transaction(() => {
      add("kept");
      return "answer";
    }),
  );
  expect(answer).toBe("answer");
  add("the User's");
  expect(db.all("SELECT word FROM kept")).toEqual([{ word: "kept" }, { word: "the User's" }]);
  expect(waits()).toBe(asked);
});

// protects=words typed in a Note whose index couldn't be written are in it once the database is free, with nothing typed since; fails_when=the refused reading is forgotten and the words are missing until the next start
test("a Note's words are indexed once another program lets go of the database", async () => {
  shortRests();
  const dataDir = await createTempDataFolder();
  const core = startCore(dataDir);
  onTestFinished(() => core.close());
  const { id } = await core.createMind({ title: "Tides" });
  const client = await connectToMind(core, id);
  writeMind(client, [note("The neap tide is the smallest.")]);
  await client.settled();
  const free = lock(join(dataDir, DATABASE_FILE));
  const indexed = () =>
    queryDatabase<{ text: string }>(
      dataDir,
      "SELECT text FROM mind_blocks WHERE mind_id = ? AND deleted_at IS NULL AND text <> ''",
      [id],
    ).map(({ text }) => text);
  await new Promise((resolve) => setTimeout(resolve, 1_500));
  expect(indexed()).toEqual([]);
  free();
  await vi.waitFor(() => expect(indexed()).toEqual(["The neap tide is the smallest."]), 10_000);
});

// protects=a long Word file being taken in pauses while another program holds the database, the app going on meanwhile, and comes in whole and in order once it is let go, with no word of unsaved changes; fails_when=each batch holds the app for five seconds, the Note says its import stopped, or paragraphs are missing or doubled
test("a Word file being taken in waits for another program without holding the app", async () => {
  const files = await createTempDataFolder();
  const path = join(files, "Tides.docx");
  const lines = Array.from({ length: 3_000 }, (_, at) => `Tide ${at + 1} came in at the quay.`);
  await writeFile(path, wordFile({ body: lines.map((each) => paragraph(each)).join("") }));
  const dataDir = await createTempDataFolder();
  const core = startCore(dataDir);
  onTestFinished(() => core.close());
  const result = await core.importWordFile({ path, origin: "own" });
  if (!result.ok) throw new Error(result.refusal);
  const client = await connectToMind(core, result.mind.id);
  const free = lock(join(dataDir, DATABASE_FILE));
  const taken = () => readMind(client).childCount;
  const stood = standing();
  await new Promise((resolve) => setTimeout(resolve, 2_500));
  expect(taken()).toBeLessThan(lines.length);
  expect(await core.unsavedChanges()).toBeNull();
  expect(stood()).toBeLessThan(4_000);
  free();
  await expect.poll(() => wordImportProgressOf(client.doc), { timeout: 20_000 }).toBeNull();
  const read = (readMind(client).toJSON().content ?? []) as { content?: { text?: string }[] }[];
  expect(read.map((block) => block.content?.[0]?.text)).toEqual(lines);
});

// protects=a Word file whose words are being stored as another program takes the database doesn't hold the app, is said to be in only once every word is stored, and comes in whole; fails_when=the words written then hold the app for five seconds, or its import is over with words not stored
test("another program takes the database as a Word file's words are stored", async () => {
  const path = join(await createTempDataFolder(), "Tides.docx");
  const lines = Array.from({ length: 300 }, (_, at) => `Tide ${at + 1} came in at the quay.`);
  await writeFile(path, wordFile({ body: lines.map((each) => paragraph(each)).join("") }));
  const dataDir = await createTempDataFolder();
  const core = startCore(dataDir);
  onTestFinished(() => core.close());
  // The Note itself, its first batch, which the User waits for, and the rest: told of, then stored.
  let told = 0;
  let free = () => {};
  core.on("mind.update", () => {
    told += 1;
    if (told === 3) free = lock(join(dataDir, DATABASE_FILE));
  });
  const stood = standing();
  const result = await core.importWordFile({ path, origin: "own" });
  if (!result.ok) throw new Error(result.refusal);
  await expect.poll(() => told).toBe(3);
  const completed = () =>
    queryDatabase<{ at: string | null }>(
      dataDir,
      "SELECT completed_at AS at FROM word_packages WHERE deleted_at IS NULL",
    )[0]?.at;
  await new Promise((resolve) => setTimeout(resolve, 2_500));
  expect(completed()).toBeNull();
  expect(stood()).toBeLessThan(4_000);
  free();
  await expect.poll(completed, { timeout: 20_000 }).not.toBeNull();
  expect(await core.unsavedChanges()).toBeNull();
  await core.close();
  const again = startCore(dataDir);
  onTestFinished(() => again.close());
  const read = readMind(await connectToMind(again, result.mind.id)).toJSON();
  const blocks = (read.content ?? []) as { content?: { text?: string }[] }[];
  expect(blocks.map((block) => block.content?.[0]?.text)).toEqual(lines);
});

// protects=Word files taken in by an earlier version are brought up to date once another program lets go of the database, the app going on meanwhile; fails_when=each holds the app for five seconds, or waits for the next start
test("earlier Word files wait for another program without holding the app", async () => {
  const files = await createTempDataFolder();
  const dataDir = await createTempDataFolder();
  const before = startCore(dataDir);
  for (const name of ["Neap", "Spring", "Slack"]) {
    const path = join(files, `${name}.docx`);
    await writeFile(path, wordFile({ body: paragraph(`The ${name} tide.`) }));
    const result = await before.importWordFile({ path, origin: "own" });
    if (!result.ok) throw new Error(result.refusal);
  }
  const versions = () =>
    queryDatabase<{ look_version: number }>(dataDir, "SELECT look_version FROM word_packages").map(
      (row) => row.look_version,
    );
  const current = versions();
  await before.close();
  queryDatabase(dataDir, "UPDATE word_packages SET look_version = 0");

  const core = startCore(dataDir);
  onTestFinished(() => core.close());
  const free = lock(join(dataDir, DATABASE_FILE));
  const stood = standing();
  await new Promise((resolve) => setTimeout(resolve, 2_500));
  expect(versions()).toEqual([0, 0, 0]);
  expect(stood()).toBeLessThan(3_000);
  free();
  await expect.poll(versions, { timeout: 20_000 }).toEqual(current);
});

// protects=files being read as another program holds the database for a second say all along that they are being read, and can be used seconds later; fails_when=one is shown as failed for a lock that short, or waits half a minute
test("a lock of a second shows on no file being read", async () => {
  const files = await createTempDataFolder();
  const paths = Array.from({ length: 6 }, (_, at) => join(files, `Tides ${at + 1}.md`));
  for (const [at, path] of paths.entries()) {
    await writeFile(path, `# Tides ${at + 1}\n\nThe tide came in at pier ${at + 1}.\n`);
  }
  const dataDir = await createTempDataFolder();
  const core = startCore(dataDir);
  onTestFinished(() => core.close());
  const statuses = new Set<string>();
  core.on("document.status", ({ status }) => statuses.add(status));
  await core.addDocuments(paths);
  const free = lock(join(dataDir, DATABASE_FILE));
  await new Promise((resolve) => setTimeout(resolve, 1_200));
  const during = (await core.listDocuments()).map(({ status }) => status);
  expect(during).not.toContain("failed");
  expect(during).not.toEqual(paths.map(() => "ready"));
  free();
  const freed = performance.now();
  await expect
    .poll(async () => (await core.listDocuments()).map(({ status }) => status), { timeout: 20_000 })
    .toEqual(paths.map(() => "ready"));
  expect(performance.now() - freed).toBeLessThan(8_000);
  expect(statuses).not.toContain("failed");
});

// protects=files that can't be read because another program keeps hold of the database say so after some seconds, and are read once it lets go; fails_when=they stay "being read" for as long as it lasts, or wait for Retry afterwards
test("a lock that lasts is said on the files it keeps from being read", async () => {
  const files = await createTempDataFolder();
  const paths = Array.from({ length: 3 }, (_, at) => join(files, `Tides ${at + 1}.md`));
  for (const path of paths) await writeFile(path, "# Tides\n\nThe tide came in at the pier.\n");
  const dataDir = await createTempDataFolder();
  const core = startCore(dataDir);
  onTestFinished(() => core.close());
  const statuses = async () => (await core.listDocuments()).map(({ status }) => status);
  await core.addDocuments(paths);
  const free = lock(join(dataDir, DATABASE_FILE));
  await expect.poll(statuses, { timeout: 20_000 }).toContain("failed");
  free();
  await expect.poll(statuses, { timeout: 20_000 }).toEqual(paths.map(() => "ready"));
});

// protects=files still waiting to be read open while another program holds the database, the app standing still for no more than a moment, and are read once it lets go; fails_when=each one opened holds the app for five seconds, fails to open, or is never read
test("files that wait to be read open while another program holds the database", async () => {
  shortRests();
  const files = await createTempDataFolder();
  const paths = Array.from({ length: 3 }, (_, at) => join(files, `Tides ${at + 1}.md`));
  for (const path of paths) await writeFile(path, "# Tides\n\nThe tide came in at the pier.\n");
  const dataDir = await createTempDataFolder();
  const before = startCore(dataDir);
  await before.addDocuments(paths);
  const statuses = async (core: Core) => (await core.listDocuments()).map(({ status }) => status);
  const read = paths.map(() => "ready");
  await expect.poll(() => statuses(before), { timeout: 20_000 }).toEqual(read);
  before.close();
  const stored = openDatabase(join(dataDir, DATABASE_FILE));
  stored.run("UPDATE documents SET status = 'queued'");
  stored.close();

  const core = startCore(dataDir);
  onTestFinished(() => core.close());
  const free = lock(join(dataDir, DATABASE_FILE));
  const began = performance.now();
  for (const { id } of await core.listDocuments()) {
    await (await core.openDocumentFile(id)).stream.cancel();
  }
  expect(performance.now() - began).toBeLessThan(4_000);
  free();
  await expect.poll(() => statuses(core), { timeout: 20_000 }).toEqual(read);
});

// protects=a folder's new files are taken in once another program lets go of the database, the app going on meanwhile; fails_when=each try to take them in holds the app for five seconds, or one is never read
test("a folder's new files wait for another program without holding the app", async () => {
  const folder = await createTempDataFolder();
  const dataDir = await createTempDataFolder();
  watchFoldersForReal();
  const core = startCore(dataDir);
  onTestFinished(() => core.close());
  await core.addLinkedFolder(folder);
  const free = lock(join(dataDir, DATABASE_FILE));
  const stood = standing();
  const names = Array.from({ length: 40 }, (_, at) => `Tides ${at + 1}`);
  for (const name of names) await writeFile(join(folder, `${name}.md`), `# ${name}\n\nHigh.\n`);
  await new Promise((resolve) => setTimeout(resolve, 8_000));
  expect(await core.listDocuments()).toEqual([]);
  expect(stood()).toBeLessThan(3_000);
  free();
  await expect
    .poll(
      async () => (await core.listDocuments()).filter((each) => each.status === "ready").length,
      {
        timeout: 30_000,
      },
    )
    .toBe(names.length);
}, 60_000);

// protects=a file that is there again is shown so though the look at the files was refused a write after it; fails_when=it is shown as out of reach until something else about it changes
test("what a refused look at the files had stored is told once the next one is over", async () => {
  shortRests();
  const files = await createTempDataFolder();
  const paths = ["Neap", "Spring"].map((name) => join(files, `${name}.md`));
  for (const path of paths) await writeFile(path, `# Tides\n\n${path} came in at the pier.\n`);
  const dataDir = await createTempDataFolder();
  const before = startCore(dataDir);
  await before.addDocuments(paths);
  const read = paths.map(() => "ready");
  await expect
    .poll(async () => (await before.listDocuments()).map(({ status }) => status))
    .toEqual(read);
  await before.close();
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  onTestFinished(() => db.close());
  db.run("UPDATE documents SET file_status = 'unavailable'");
  const order = db.all<{ id: string }>("SELECT id FROM documents WHERE deleted_at IS NULL");
  const [first, last] = order.map(({ id }) => id);
  db.exec(`CREATE TRIGGER refused BEFORE UPDATE ON documents WHEN NEW.id = '${last}'
    BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END`);
  const available = () =>
    db
      .all<{ id: string }>("SELECT id FROM documents WHERE file_status = 'available'")
      .map(({ id }) => id);

  const core = startCore(dataDir);
  onTestFinished(() => core.close());
  const told = new Set<string>();
  core.on("document.status", ({ id }) => told.add(id));
  await expect.poll(available, { timeout: 20_000 }).toEqual([first]);
  db.exec("DROP TRIGGER refused");
  await expect.poll(() => [...told].sort(), { timeout: 20_000 }).toEqual([first, last].sort());
}, 60_000);
