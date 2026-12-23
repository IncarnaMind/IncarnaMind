/** The words in the pictures of a deck, a Word file and a PDF, read on this computer (#5038). */
import { describe, expect, test, vi } from "vitest";
import type { Core, Document, TextRecognizer } from "../../src/core";
import { createFakeTextRecognizer, type FakeScanLine } from "../../src/core/documents/scan/fake";
import { createTempDataFolder, NO_MODEL_FILES, queryDatabase, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import {
  PICTURED_FORMATS,
  type PicturedFormat,
  picturedFile,
  tableLines,
} from "../helpers/picturedFiles";

const OWN = [
  "The harbour office publishes its fees every spring.",
  "The fees for this year are in the table below.",
] as const;
const FEES = tableLines([
  ["Fee", "Amount"],
  ["Quarterly storage", "$1,240"],
  ["Crane hire", "$315"],
]);

/** A recognizer that reads `lines` on every picture, counting them. */
function reader(lines: readonly FakeScanLine[], delayMs = 0) {
  const pages = Object.fromEntries([1, 2].map((page) => [String(page), { lines: [...lines] }]));
  const fake = createFakeTextRecognizer({ script: { pages }, delayMs });
  const read = vi.fn(fake.read);
  const readFile = vi.fn(fake.readFile);
  const recognizer: TextRecognizer = {
    load: (files) => fake.load(files),
    read,
    readFile,
    close: () => fake.close(),
  };
  return {
    adapters: { textRecognizer: recognizer, textRecognitionModelSource: NO_MODEL_FILES },
    count: () => (readFile.mock.calls.length > 0 ? readFile : read).mock.calls.length,
  };
}

const pathOf = async (format: PicturedFormat, options?: Parameters<typeof picturedFile>[2]) =>
  writeSourceFile(await createSourceFolder(), `Fees.${format}`, picturedFile(format, OWN, options));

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

describe("the pictures in a file", { timeout: 60_000 }, () => {
  test.each(PICTURED_FORMATS)("a %s's are read once it is ready, its rows kept", async (format) => {
    const dataDir = await createTempDataFolder();
    const { adapters } = reader(FEES);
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
});
