/** What stops the search for a file's pictures, and what is left of them then (#5038). */
import { beforeEach, describe, expect, test, vi } from "vitest";

type Finder = import("../../src/core/documents/pictures/finder").PictureFinder;

const finders = vi.hoisted(() => ({
  opened: 0,
  /** Stands in the way of the finder's next answer. */
  next: null as ((next: () => ReturnType<Finder["next"]>) => ReturnType<Finder["next"]>) | null,
}));

vi.mock("../../src/core/documents/pictures/finder", async (original) => {
  const actual = await original<typeof import("../../src/core/documents/pictures/finder")>();
  return {
    startPictureFinder: (): Finder => {
      const finder = actual.startPictureFinder();
      return {
        ...finder,
        open(file) {
          finders.opened++;
          finder.open(file);
        },
        next: () => (finders.next ? finders.next(finder.next) : finder.next()),
      };
    },
  };
});

import type { Core, Document } from "../../src/core";
import { createTempDataFolder, queryDatabase, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { pdfRepeating, picturedFile, tableLines } from "../helpers/picturedFiles";
import { pictureReader } from "../helpers/pictureReader";

const FEES = tableLines([["Quarterly storage", "$1,240"]]);
const OWN = ["The harbour office is open.", "The fees are in the table."] as const;

const picturesRead = (dataDir: string, { id }: Document) =>
  queryDatabase<{ pictures_read: string | null }>(
    dataDir,
    "SELECT pictures_read FROM documents WHERE id = ?",
    [id],
  )[0]?.pictures_read;

async function added(
  file: Uint8Array,
  { adapters } = pictureReader(FEES),
  told: (document: Document) => void = () => {},
) {
  const dataDir = await createTempDataFolder();
  const core = startCore(dataDir, adapters);
  core.on("document.status", told);
  const [document] = await addAndProcess(core, [
    await writeSourceFile(await createSourceFolder(), "Fees.pdf", file),
  ]);
  if (!document) throw new Error("not added");
  return { core, dataDir, document };
}

beforeEach(() => {
  finders.opened = 0;
  finders.next = null;
});

describe("looking for a file's pictures", { timeout: 60_000 }, () => {
  test("the words already read are told of when it stops halfway", async () => {
    let found = 0;
    let told = 0;
    finders.next = async (next) => {
      const answer = await next();
      if ("found" in answer && ++found === 3) {
        told = 0;
        throw new Error("The picture worker stopped (exit code 1).");
      }
      return answer;
    };
    const { core, dataDir, document } = await added(
      pdfRepeating([false, false, false]),
      undefined,
      () => told++,
    );
    await vi.waitFor(() => expect(found).toBe(3), 15_000);
    await vi.waitFor(() => expect(told).toBeGreaterThan(0), 8_000);
    expect(picturesRead(dataDir, document)).toBe("started");
    const passages = await core.searchPassages("quarterly storage", { mode: "keyword" });
    expect(passages.map(({ pageFrom }) => pageFrom)).toEqual([1]);
  });

  test("a file it can't open is tried at two more starts, and then left", async () => {
    finders.next = async () => ({ error: "Invalid PDF structure." });
    const { core, dataDir, document } = await added(picturedFile("pdf", OWN));
    const settled = (read: string | RegExp) =>
      vi.waitFor(() => expect(picturesRead(dataDir, document)).toMatch(read), 15_000);
    await settled(/^failed$/);
    core.close();
    for (const read of [/^failed again$/, /PP-OCR/]) {
      const again = startCore(dataDir, pictureReader(FEES).adapters);
      await settled(read);
      again.close();
    }
    expect(finders.opened).toBe(3);

    finders.next = null;
    const last = startCore(dataDir, pictureReader(FEES).adapters);
    const [tides] = await addAndProcess(last, [
      await writeSourceFile(await createSourceFolder(), "Tides.pdf", picturedFile("pdf", OWN)),
    ]);
    if (!tides) throw new Error("not added");
    await vi.waitFor(() => expect(picturesRead(dataDir, tides)).toContain("PP-OCR"), 15_000);
    expect(finders.opened).toBe(4);
    const passages = await last.searchPassages("quarterly storage", { mode: "keyword" });
    expect(passages.map(({ documentId }) => documentId)).toEqual([tides.id]);
  });

  test("a file it can open the next time has its words then", async () => {
    finders.next = async () => ({ error: "The file is in use." });
    const { core, dataDir, document } = await added(picturedFile("pdf", OWN));
    await vi.waitFor(() => expect(picturesRead(dataDir, document)).toBe("failed"), 15_000);
    core.close();
    finders.next = null;
    const again = startCore(dataDir, pictureReader(FEES).adapters);
    await vi.waitFor(() => expect(picturesRead(dataDir, document)).toContain("PP-OCR"), 15_000);
    expect(await again.searchPassages("quarterly storage", { mode: "keyword" })).toHaveLength(1);
  });

  test("a picture found waits for a file added while it was looked for", async () => {
    const files = await createSourceFolder();
    const tides = await writeSourceFile(files, "Tides.md", "Spring tides come at new moon.\n");
    let running: Core | null = null;
    let status: string | undefined;
    const reader = pictureReader(FEES, {
      async held() {
        const all = await running?.listDocuments();
        status = all?.find(({ name }) => name === "Tides")?.status;
      },
    });
    finders.next = async (next) => {
      const answer = await next();
      if ("found" in answer) await running?.addDocuments([tides]);
      return answer;
    };
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir, reader.adapters);
    running = core;
    const fees = await writeSourceFile(files, "Fees.pdf", picturedFile("pdf", OWN));
    const [document] = await addAndProcess(core, [fees]);
    if (!document) throw new Error("not added");
    await vi.waitFor(() => expect(picturesRead(dataDir, document)).toContain("PP-OCR"), 15_000);
    expect(status).toBe("ready");
    expect(await core.searchPassages("quarterly storage", { mode: "keyword" })).toHaveLength(1);
  });
});
