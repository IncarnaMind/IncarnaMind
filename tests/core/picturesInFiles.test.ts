/** The words in the pictures of a deck, a Word file and a PDF, read on this computer (#5038). */
import { basename, dirname, join } from "node:path";
import { beforeAll, describe, expect, test, vi } from "vitest";

vi.mock("../../src/renderer/src/core", () => ({
  core: { on: () => () => undefined, annotationCounts: async () => ({}) },
  files: {},
}));

import { type Core, DATABASE_FILE, type Document } from "../../src/core";
import { openDatabase } from "../../src/core/storage";
import { evaluateFileCheck } from "../../src/renderer/src/fileCheck";
import { buildAgentShim, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { createTempDataFolder, queryDatabase, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import {
  deckRepeating,
  PICTURED_FORMATS,
  type PicturedFormat,
  pdfRepeating,
  picturedFile,
  tableLines,
} from "../helpers/picturedFiles";
import { pictureReader } from "../helpers/pictureReader";

const OWN = [
  "The harbour office publishes its fees every spring.",
  "The fees for this year are in the table below.",
] as const;
const FEES = tableLines([
  ["Fee", "Amount"],
  ["Quarterly storage", "$1,240"],
  ["Crane hire", "$315"],
]);

const pathOf = async (format: PicturedFormat, options?: Parameters<typeof picturedFile>[2]) =>
  writeSourceFile(await createSourceFolder(), `Fees.${format}`, picturedFile(format, OWN, options));

/** A file's own text and the words of its pictures, as they are stored: ids, vectors and all. */
const stored = (dataDir: string, { id }: Document) => ({
  units: queryDatabase<{ id: string; text: string }>(
    dataDir,
    `SELECT id, content_hash, page, kind, label, anchors, text FROM document_pages
     WHERE document_id = ? AND deleted_at IS NULL ORDER BY page`,
    [id],
  ),
  passages: queryDatabase<{ id: string; text: string }>(
    dataDir,
    `SELECT id, position, page_from, page_to, text, hex(embedding) AS vector FROM passages
     WHERE document_id = ? AND deleted_at IS NULL ORDER BY position`,
    [id],
  ),
});

const times = (text: string, of: string) => text.split(of).length - 1;
const saysStorage = (dataDir: string, document: Document) => {
  const { units, passages } = stored(dataDir, document);
  return [units, passages].map((rows) =>
    times(rows.map(({ text }) => text).join("\n"), "Quarterly storage"),
  );
};

/** Something the test lets go of when it is ready to. */
function gate() {
  let open = () => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open: () => open(), held: () => opened };
}

const readAll = (dataDir: string, document: Document) =>
  vi.waitFor(() => expect(picturesRead(dataDir, document)).toContain("PP-OCR"), 15_000);

const picturesRead = (dataDir: string, { id }: Document) =>
  queryDatabase<{ pictures_read: string | null }>(
    dataDir,
    "SELECT pictures_read FROM documents WHERE id = ?",
    [id],
  )[0]?.pictures_read;

const found = async (core: Core, query: string) =>
  (await core.searchPassages(query, { mode: "keyword" })).map(({ pageFrom, text }) => ({
    pageFrom,
    text,
  }));

beforeAll(async () => {
  await buildAgentShim();
}, 60_000);

describe("the pictures in a file", { timeout: 60_000 }, () => {
  test.each(PICTURED_FORMATS)("a %s's are read once it is ready, its rows kept", async (format) => {
    const dataDir = await createTempDataFolder();
    const { adapters } = pictureReader(FEES);
    const core = startCore(dataDir, adapters);
    const [document] = await addAndProcess(core, [await pathOf(format)]);
    if (!document) throw new Error("not added");
    const before = await found(core, "harbour office spring");
    await vi.waitFor(() => expect(picturesRead(dataDir, document)).toContain("PP-OCR"), 8_000);

    const [passage, ...more] = await found(core, "quarterly storage");
    expect(more).toEqual([]);
    expect(passage?.pageFrom).toBe(format === "docx" ? 1 : 2);
    expect(passage?.text).toMatch(/Quarterly storage\s*\|?\s*\$1,240/);
    expect(await found(core, "harbour office spring")).toEqual(before);
  });

  test("one the size of a logo isn't read, nothing is fetched for it, and its Document isn't updated", async () => {
    const dataDir = await createTempDataFolder();
    const { adapters, load, asked } = pictureReader(FEES);
    const core = startCore(dataDir, adapters);
    const added = await addAndProcess(
      core,
      await Promise.all(PICTURED_FORMATS.map((format) => pathOf(format, { small: true }))),
    );
    const updatedAt = async () => (await core.listDocuments()).map((each) => each.updatedAt);
    const before = added.map((document) => stored(dataDir, document));
    const updated = await updatedAt();
    for (const document of added) await readAll(dataDir, document);
    expect(added.map((document) => stored(dataDir, document))).toEqual(before);
    expect(await updatedAt()).toEqual(updated);
    expect(asked).not.toHaveBeenCalled();
    expect(load).not.toHaveBeenCalled();
  });

  test("one on many slides is read once, for the first", async () => {
    const dataDir = await createTempDataFolder();
    const { adapters, asked } = pictureReader(FEES);
    const core = startCore(dataDir, adapters);
    const path = await writeSourceFile(
      await createSourceFolder(),
      "Fees.pptx",
      deckRepeating(["Fees in spring", "Fees in summer", "Fees in autumn"]),
    );
    const [document] = await addAndProcess(core, [path]);
    if (!document) throw new Error("not added");
    await readAll(dataDir, document);
    expect(asked.mock.calls).toEqual([[1]]);
    expect((await found(core, "quarterly storage")).map(({ pageFrom }) => pageFrom)).toEqual([1]);
  });

  test("one on two pages of a PDF isn't read, and others of its size are", async () => {
    const dataDir = await createTempDataFolder();
    const { adapters, asked } = pictureReader(FEES);
    const core = startCore(dataDir, adapters);
    const path = await writeSourceFile(
      await createSourceFolder(),
      "Fees.pdf",
      pdfRepeating([false, true, true, false, false]),
    );
    const [document] = await addAndProcess(core, [path]);
    if (!document) throw new Error("not added");
    await readAll(dataDir, document);
    expect(asked.mock.calls).toEqual([[4], [5]]);
  });

  test("where the text reader can't be had, the file is ready and nothing is wrong with it", async () => {
    const dataDir = await createTempDataFolder();
    const { adapters, asked } = pictureReader(FEES);
    adapters.textRecognizer.load = vi.fn(async () => {
      throw new Error("The model didn't start.");
    });
    const core = startCore(dataDir, adapters);
    const [document] = await addAndProcess(core, [await pathOf("pptx")]);
    if (!document) throw new Error("not added");
    await vi.waitFor(() => expect(adapters.textRecognizer.load).toHaveBeenCalled(), 8_000);
    await vi.waitFor(() => expect(picturesRead(dataDir, document)).toBeNull(), 8_000);
    expect(asked).not.toHaveBeenCalled();
    const [now] = await core.listDocuments();
    expect(now).toMatchObject({ status: "ready", failure: null, scan: null });
    expect(await core.getTextRecognitionModel()).toMatchObject({ state: "not-downloaded" });
  });

  test.each(PICTURED_FORMATS)(
    "a %s read again for another reason keeps their words, once, and what it had",
    async (format) => {
      const dataDir = await createTempDataFolder();
      const first = pictureReader(FEES);
      const before = startCore(dataDir, first.adapters);
      const [document] = await addAndProcess(before, [await pathOf(format)]);
      if (!document) throw new Error("not added");
      await readAll(dataDir, document);
      const had = stored(dataDir, document);
      expect(saysStorage(dataDir, document)).toEqual([1, 1]);
      before.close();
      const db = openDatabase(join(dataDir, DATABASE_FILE));
      try {
        db.run("UPDATE documents SET processing_version = 39");
      } finally {
        db.close();
      }

      const second = pictureReader(FEES);
      const after = startCore(dataDir, second.adapters);
      await vi.waitFor(
        () =>
          expect(
            queryDatabase<{ version: number }>(
              dataDir,
              "SELECT processing_version AS version FROM documents WHERE status = 'ready'",
            )[0]?.version,
          ).toBeGreaterThan(39),
        15_000,
      );
      await readAll(dataDir, document);
      expect(saysStorage(dataDir, document)).toEqual([1, 1]);
      expect(stored(dataDir, document).passages).toEqual(had.passages);
      expect(await found(after, "quarterly storage")).toHaveLength(1);
      expect(second.asked).not.toHaveBeenCalled();
    },
  );

  test.each(PICTURED_FORMATS)(
    "a new version of a %s has its own pictures' words",
    async (format) => {
      const dataDir = await createTempDataFolder();
      const first = pictureReader(FEES);
      const before = startCore(dataDir, first.adapters);
      const path = await pathOf(format);
      const [document] = await addAndProcess(before, [path]);
      if (!document) throw new Error("not added");
      await readAll(dataDir, document);
      before.close();

      const { open, held } = gate();
      const second = pictureReader(tableLines([["Pilotage", "$88"]]), { held });
      const changed = [
        "The harbour office moved in March.",
        "The new fees are in the table below.",
      ];
      await writeSourceFile(
        dirname(path),
        basename(path),
        picturedFile(format, changed as [string, string], { tint: 90 }),
      );
      const after = startCore(dataDir, second.adapters);
      await vi.waitFor(() => expect(second.asked).toHaveBeenCalled(), 20_000);
      expect(picturesRead(dataDir, document)).toBe("started");
      expect(await found(after, "quarterly storage")).toEqual([]);
      open();
      await readAll(dataDir, document);
      expect(await found(after, "quarterly storage")).toEqual([]);
      expect(await found(after, "pilotage")).toHaveLength(1);
    },
  );

  test("a Document removed while they are read is left without half of their words", async () => {
    const dataDir = await createTempDataFolder();
    const { open, held } = gate();
    const { adapters, asked } = pictureReader(FEES, { held });
    const core = startCore(dataDir, adapters);
    const [document, other] = await addAndProcess(core, [
      await pathOf("pdf"),
      await pathOf("docx"),
    ]);
    if (!document || !other) throw new Error("not added");
    await vi.waitFor(() => expect(asked).toHaveBeenCalled(), 8_000);
    const first = [document, other].find((each) => picturesRead(dataDir, each) === "started");
    if (!first) throw new Error("none is being read");
    const next = first === document ? other : document;
    await core.deleteDocument(first.id);
    open();
    await readAll(dataDir, next);
    expect(await found(core, "quarterly storage")).toHaveLength(1);
    expect(saysStorage(dataDir, first).every((said) => said === 0)).toBe(true);
  });

  // protects=a Document deleted before the words in its pictures were read, and brought back, has them read in the same start; fails_when=they are found only after the next start
  test("a Document brought back has those not read yet read (#5195)", async () => {
    const dataDir = await createTempDataFolder();
    const { open, held } = gate();
    const { adapters, asked } = pictureReader(FEES, { held });
    const core = startCore(dataDir, adapters);
    const [document] = await addAndProcess(core, [await pathOf("pdf")]);
    if (!document) throw new Error("not added");
    await vi.waitFor(() => expect(asked).toHaveBeenCalled(), 8_000);
    await core.deleteDocument(document.id);
    open();
    await vi.waitFor(() => expect(picturesRead(dataDir, document)).toBeNull(), 8_000);
    await core.restore([{ kind: "document", id: document.id }]);
    await readAll(dataDir, document);
    expect(await found(core, "quarterly storage")).toHaveLength(1);
  });

  test("the app closed while they are read goes on at the next start", async () => {
    const dataDir = await createTempDataFolder();
    const first = pictureReader(FEES, { held: () => new Promise(() => {}) });
    const before = startCore(dataDir, first.adapters);
    const [document] = await addAndProcess(before, [await pathOf("pdf")]);
    if (!document) throw new Error("not added");
    await vi.waitFor(() => expect(first.asked).toHaveBeenCalled(), 8_000);
    const had = stored(dataDir, document);
    before.close();
    expect(picturesRead(dataDir, document)).toBeNull();
    expect(stored(dataDir, document)).toEqual(had);

    const after = startCore(dataDir, pictureReader(FEES).adapters);
    await readAll(dataDir, document);
    expect(saysStorage(dataDir, document)).toEqual([1, 1]);
    expect(await found(after, "quarterly storage")).toHaveLength(1);
  });

  test.each(PICTURED_FORMATS)(
    "a result and a Citation of a %s from before they were read stand after it",
    async (format) => {
      const claim = "The harbour office publishes its fees every spring.";
      const { open, held } = gate();
      const { adapters } = pictureReader(FEES, { held });
      const { core, dataDir } = await startAgentsCore(
        checkingModel({ [claim]: { verdict: "supported", quote: OWN[0], says: "It says so." } }),
        adapters,
      );
      const draft = await writeSourceFile(await createSourceFolder(), "Draft.md", `${claim}\n`);
      const [report, document] = await addAndProcess(core, [draft, await pathOf(format)]);
      if (!report || !document) throw new Error("not added");
      const item = { kind: "file", documentId: report.id } as const;
      const resultNow = async () => {
        const checkDoc = await core.readCheckDoc(item);
        if (!checkDoc) throw new Error("No check.");
        const { evaluation } = evaluateFileCheck(checkDoc, {
          documents: await core.listDocuments(),
          keptCitationTexts: [],
          folderId: null,
        });
        return evaluation.claims.map(({ shown }) => shown);
      };
      const recheck = () =>
        core.recheckCitation({
          mindId: null,
          documentId: document.id,
          contentHash: document.contentHash,
          quote: OWN[1],
          pageFrom: format === "docx" ? 1 : 2,
          pageTo: format === "docx" ? 1 : 2,
        });
      await core.checkItem({ item });
      const result = await resultNow();
      expect(result).toMatchObject([{ state: "supported" }]);
      const cited = await recheck();
      open();
      await readAll(dataDir, document);
      expect(await resultNow()).toEqual(result);
      expect(await recheck()).toEqual(cited);
    },
  );
});
