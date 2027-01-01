import { cp, rename, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { type Core, DATABASE_FILE, type Document } from "../../src/core";
import { openDatabase } from "../../src/core/storage";
import {
  createMemoryKeychain,
  createTempDataFolder,
  NO_MODEL_FILES,
  startCore,
} from "../helpers/core";
import {
  addAndProcess,
  createSourceFolder,
  documentAt,
  linkAndProcess,
  sha256,
  waitForDocuments,
  writeSourceFile,
} from "../helpers/documents";
import { lockFor } from "../helpers/lockedDatabase";
import { docxOf } from "../helpers/office";
import { buildPdf } from "../helpers/pdf";
import { pptxOf } from "../helpers/pptx";
import { scanPdf, slowRecognizer } from "../helpers/slowScans";
import { stopsDuring } from "../helpers/stops";

const slide = (text: string) =>
  `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Text"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr/>
   <p:txBody><a:bodyPr/><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp>`;

/** One file of each kind, saying `word` with the kind after it, so each is found by its own word. */
const FILES: Record<string, (word: string) => string | Uint8Array> = {
  "Lease.pdf": (word) => buildPdf([{ lines: [`The rent of the quay is ${word}pdf.`] }]),
  "Offer.docx": (word) => docxOf([{ text: `The price of the crane is ${word}docx.` }]),
  "Notes.md": (word) => `# Harbour\n\nThe depth of the basin is ${word}markdown.`,
  "Review.pptx": (word) => pptxOf({ slides: [{ shapes: slide(`Berths rose to ${word}pptx.`) }] }),
};
const NAMES = Object.keys(FILES);
const wordOf = (name: string, word: string) =>
  `${word}${name.endsWith(".md") ? "markdown" : name.slice(name.lastIndexOf(".") + 1)}`;

const writeAll = (folder: string, word: string) =>
  Promise.all(NAMES.map((name) => writeSourceFile(folder, name, FILES[name]?.(word) ?? "")));

const settled = (documents: readonly Document[]) => {
  expect(documents).toHaveLength(NAMES.length);
  for (const { status } of documents) expect(["ready", "failed", "no-text"]).toContain(status);
};

/** The Documents whose words aren't those of their file now, once everything has been read. */
async function outOfDate(core: Core): Promise<string[]> {
  await core.reconcileDocuments();
  const documents = await waitForDocuments(core, settled);
  expect(documents.filter(({ failure }) => failure !== null)).toEqual([]);
  const wrong: string[] = [];
  for (const name of NAMES) {
    const [now] = await core.searchPassages(wordOf(name, "amber"), { mode: "keyword", limit: 1 });
    const [old] = await core.searchPassages(wordOf(name, "cobalt"), { mode: "keyword", limit: 1 });
    if (!now || old) wrong.push(name);
  }
  return wrong;
}

/** Edits every file, stops the app after each write the edit makes, and starts it again. */
async function expectReadAfterEveryStop(
  added: (core: Core, folder: string) => Promise<unknown>,
  edit: (folder: string) => Promise<unknown>,
): Promise<void> {
  const dataDir = await createTempDataFolder();
  const folder = await createSourceFolder();
  const keychain = createMemoryKeychain();
  const core = startCore(dataDir, { keychain });
  await writeAll(folder, "cobalt");
  await added(core, folder);
  const stops = await stopsDuring(dataDir, keychain, async () => {
    await edit(folder);
    expect(await outOfDate(core)).toEqual([]);
  });
  core.close();
  // One for each file at least: the new version noticed, and its text stored.
  expect(stops.length).toBeGreaterThan(NAMES.length * 2);

  const wrong: Record<number, string[]> = {};
  for (const [at, stop] of stops.entries()) {
    const next = startCore(stop.dataDir, { keychain });
    const names = await outOfDate(next);
    if (names.length > 0) wrong[at] = names;
    next.close();
  }
  expect(wrong).toEqual({});
}

describe("An edited file whose reading was cut off (#4952)", { timeout: 60_000 }, () => {
  test("a file added by itself is read at the next start, wherever the app stopped", () =>
    expectReadAfterEveryStop(
      (core, folder) =>
        addAndProcess(
          core,
          NAMES.map((name) => join(folder, name)),
        ),
      (folder) => writeAll(folder, "amber"),
    ));

  test("so is one in a Linked folder", () =>
    expectReadAfterEveryStop(linkAndProcess, (folder) => writeAll(folder, "amber")));

  test("so is one renamed and edited while the app was closed", () =>
    expectReadAfterEveryStop(linkAndProcess, async (folder) => {
      for (const name of NAMES) {
        const renamed = join(folder, `Final ${name}`);
        await rename(join(folder, name), renamed);
        await writeFile(renamed, FILES[name]?.("amber") ?? "");
      }
    }));

  test("a Library an earlier version left this way is put right once, and nothing else is read", async () => {
    const dataDir = await createTempDataFolder();
    const folder = await createSourceFolder();
    const before = startCore(dataDir);
    await writeAll(folder, "cobalt");
    await writeSourceFile(folder, "Touched.md", "The gate is copper.");
    await writeSourceFile(folder, "Untouched.md", "The wall is granite.");
    await linkAndProcess(before, folder);
    before.close();

    // What an earlier version stored of an edited file before it stopped: its size and time.
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    await writeAll(folder, "amber");
    await writeSourceFile(folder, "Touched.md", "The gate is copper.");
    for (const name of [...NAMES, "Touched.md"]) {
      const path = join(folder, name);
      const { size, mtimeMs } = await stat(path);
      db.run("UPDATE documents SET size = ?, file_mtime_ms = ? WHERE path = ?", [
        BigInt(size),
        mtimeMs,
        path,
      ]);
    }
    // One read before versions kept their time, which 0116 then took from the row.
    db.run(
      `UPDATE document_pages SET version_at = (
         SELECT strftime('%Y-%m-%dT%H:%M:%fZ', d.file_mtime_ms / 1000.0, 'unixepoch')
         FROM documents d WHERE d.id = document_id)
       WHERE document_id = (SELECT id FROM documents WHERE path = ?)`,
      [join(folder, "Lease.pdf")],
    );
    db.run("DELETE FROM schema_migrations WHERE version = 205");
    db.close();

    const read = new Set<string>();
    const after = startCore(dataDir);
    after.on("document.status", ({ path, status }) => {
      if (status === "queued" || status === "extracting") read.add(path);
    });
    await after.reconcileDocuments();
    const documents = await waitForDocuments(after, (all) => {
      for (const { status } of all) expect(status).toBe("ready");
      expect(read.size).toBe(NAMES.length);
    });
    expect([...read].sort()).toEqual(NAMES.map((name) => join(folder, name)).sort());
    for (const name of NAMES) {
      const [found] = await after.searchPassages(wordOf(name, "amber"), { mode: "keyword" });
      expect(found?.documentName).toBe(name.slice(0, name.lastIndexOf(".")));
      expect(await after.searchPassages(wordOf(name, "cobalt"), { mode: "keyword" })).toEqual([]);
    }

    // The text a Citation into the old version quotes is still kept.
    const notes = documentAt(documents, join(folder, "Notes.md"));
    const old = await after.readVersionText({
      documentId: notes.id,
      contentHash: sha256(FILES["Notes.md"]?.("cobalt") ?? ""),
      pageFrom: null,
      pageTo: null,
    });
    expect(JSON.stringify(old)).toContain("cobaltmarkdown");
    after.close();

    read.clear();
    const again = startCore(dataDir);
    again.on("document.status", ({ path, status }) => {
      if (status !== "ready") read.add(path);
    });
    await again.reconcileDocuments();
    expect([...read]).toEqual([]);
  });
});

describe("A file being read as the app ends (#5195)", { timeout: 60_000 }, () => {
  /** The app, whose reader of scanned pages reads none until `release`. */
  async function reading(dataDir: string, files: readonly string[] = []) {
    const slow = slowRecognizer();
    const core = startCore(dataDir, {
      textRecognizer: slow.recognizer,
      textRecognitionModelSource: NO_MODEL_FILES,
      scansAtOnce: 2,
    });
    if (files.length > 0) await core.addDocuments([...files]);
    return { core, release: slow.release };
  }
  const stateOf = (documents: readonly Document[]) =>
    Object.fromEntries(
      documents.map(({ name, status, failure }) => [name, failure?.reason ?? status]),
    );
  const states = (core: Core, expected: Record<string, string>) =>
    waitForDocuments(core, (all) => expect(stateOf(all)).toEqual(expected));
  /** What the next start finds if the process ends now: its files, copied as they are. */
  async function endedNow(dataDir: string): Promise<string> {
    const next = await createTempDataFolder();
    await cp(dataDir, next, { recursive: true, filter: (path) => !path.endsWith("-shm") });
    return next;
  }

  // protects=only an end nobody asked for counts against a file: quits and the system's shutdown never do, however many, a first crash has it read again and a second marks it failed; fails_when=an orderly end leaves it as one that stopped the app, or a crash is forgotten at a quit after it.
  test("goes on after every quit and shutdown, and after one crash, not after two", async () => {
    const folder = await createSourceFolder();
    const file = await writeSourceFile(folder, "Lease.pdf", scanPdf());
    let dataDir = await createTempDataFolder();
    let files = [file];
    const run = async (end: (core: Core) => void) => {
      const { core } = await reading(dataDir, files);
      files = [];
      await states(core, { Lease: "extracting" });
      end(core);
      dataDir = await endedNow(dataDir);
      core.close();
    };
    const quit = (core: Core) => core.close();
    const shutDown = (core: Core) => core.sessionEnding();
    const crash = () => undefined;

    for (const end of [quit, shutDown, shutDown, crash, quit, shutDown]) await run(end);
    const kept = await endedNow(dataDir);
    const again = await reading(kept);
    again.release();
    await states(again.core, { Lease: "ready" });
    again.core.close();

    await run(crash);
    const { core } = await reading(dataDir);
    await states(core, { Lease: "app-stopped" });
    core.close();
  });

  // protects=quitting as another program holds the database for a moment never counts against the file being read, however often; fails_when=the mark that it was open stays, and after two such quits it waits for Retry
  test("goes on after quits during which another program holds the database", async () => {
    const folder = await createSourceFolder();
    let files = [await writeSourceFile(folder, "Lease.pdf", scanPdf())];
    const dataDir = await createTempDataFolder();
    for (const _ of [1, 2, 3]) {
      const { core } = await reading(dataDir, files);
      files = [];
      await states(core, { Lease: "extracting" });
      await lockFor(join(dataDir, DATABASE_FILE), 1_500);
      core.close();
    }
    const again = await reading(dataDir);
    again.release();
    await states(again.core, { Lease: "ready" });
    again.core.close();
  });

  // protects=files read together when the app crashed are read again one after another, after the others, so a second crash fails only the one at fault; fails_when=two of them are read at once, or before a file that was waiting; no_claim=a file that crashes the app only as its later scanned pages are read.
  test("several cut off together are read again one at a time, after the others", async () => {
    const dataDir = await createTempDataFolder();
    const folder = await createSourceFolder();
    const files = [];
    for (const name of ["A.pdf", "B.pdf", "C.pdf"])
      files.push(await writeSourceFile(folder, name, scanPdf()));
    const first = await reading(dataDir, files);
    await states(first.core, { A: "extracting", B: "extracting", C: "queued" });
    const crashed = await endedNow(dataDir);
    first.core.close();

    const second = await reading(crashed);
    await states(second.core, { A: "queued", B: "queued", C: "extracting" });
    const order: string[] = [];
    second.core.on("document.status", ({ name, status }) => {
      if (order.at(-1) !== `${name} ${status}`) order.push(`${name} ${status}`);
    });
    second.release();
    await states(second.core, { A: "ready", B: "ready", C: "ready" });
    const inTurn = ["C ready", "A extracting", "A ready", "B extracting"];
    expect(order.filter((entry) => inTurn.includes(entry))).toEqual(inTurn);
    second.core.close();
  });

  // protects=a file added while one that was cut off is read again waits for it, so a second crash still names the one at fault; fails_when=the two are read together; no_claim=a Transcript or a web page an Answer waits for, which are read at once.
  test("a file added meanwhile waits for the one read again alone", async () => {
    const dataDir = await createTempDataFolder();
    const folder = await createSourceFolder();
    const first = await reading(dataDir, [await writeSourceFile(folder, "A.pdf", scanPdf())]);
    await states(first.core, { A: "extracting" });
    const crashed = await endedNow(dataDir);
    first.core.close();

    const second = await reading(crashed);
    await states(second.core, { A: "extracting" });
    await second.core.addDocuments([await writeSourceFile(folder, "Late.md", "Read last.")]);
    const order: string[] = [];
    second.core.on("document.status", ({ name, status }) => order.push(`${name} ${status}`));
    second.release();
    await states(second.core, { A: "ready", Late: "ready" });
    expect(order.indexOf("A ready")).toBeGreaterThanOrEqual(0);
    expect(order.indexOf("Late extracting")).toBeGreaterThan(order.indexOf("A ready"));
    second.core.close();
  });
});
