import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";
import { createAddressPdfs } from "../../src/core/sources/addressPdfs";
import { addSourceFile } from "../../src/core/sources/sourceFiles";
import { openDatabase } from "../../src/core/storage";
import { createTempDataFolder } from "../helpers/core";

test("an address PDF refused before it is added leaves no downloaded copy", async () => {
  const data = await createTempDataFolder();
  const db = openDatabase(join(data, "test.sqlite"));
  const folder = join(data, "Sources");
  try {
    const pdfs = createAddressPdfs({
      db,
      now: () => "2026-01-01T00:00:00.000Z",
      folder,
      addFile: async () => {
        throw new Error("disk full");
      },
      document: () => {
        throw new Error("No Document was stored");
      },
    });
    await expect(
      pdfs.keep(
        { pdf: Buffer.from("private PDF"), url: "https://example.test/a.pdf" },
        "https://example.test/a.pdf",
        null,
      ),
    ).rejects.toThrow("disk full");
    expect(await readdir(folder)).toEqual([]);
  } finally {
    db.close();
  }
});

test("a copy already belonging to a Document stays when a later step fails", async () => {
  const path = join(await createTempDataFolder(), "kept.pdf");
  await writeFile(path, "Document words");
  await expect(
    addSourceFile(
      path,
      null,
      async (_path, _folder, stored) => {
        stored("document");
        throw new Error("later failure");
      },
      () => {},
    ),
  ).rejects.toThrow("later failure");
  expect(await readFile(path, "utf8")).toBe("Document words");
});
