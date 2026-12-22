import { rename, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { type Core, DATABASE_FILE, type Document } from "../../src/core";
import { openDatabase } from "../../src/core/storage";
import { createMemoryKeychain, createTempDataFolder, startCore } from "../helpers/core";
import {
  addAndProcess,
  createSourceFolder,
  documentAt,
  linkAndProcess,
  sha256,
  waitForDocuments,
  waitForProcessing,
  writeSourceFile,
} from "../helpers/documents";
import { docxOf } from "../helpers/office";
import { buildPdf } from "../helpers/pdf";
import { pptxOf } from "../helpers/pptx";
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
  // The app says so where it stopped during a reading, and reads the file on Retry.
  const stopped = documents.filter(({ failure }) => failure?.reason === "app-stopped");
  for (const { id } of stopped) await core.retryDocument(id);
  await waitForProcessing(
    core,
    documents.map(({ id }) => id),
  );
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
    db.run("DELETE FROM schema_migrations WHERE version = 206");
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
