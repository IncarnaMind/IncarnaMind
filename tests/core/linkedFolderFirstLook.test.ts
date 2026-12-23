import { appendFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";
import { walkLinkedFolderParts } from "../../src/core/documents/linkedFolderWalk";
import { createTempDataFolder, startCore, watchFoldersForReal } from "../helpers/core";
import { createSourceFolder, linkAndProcess, writeSourceFile } from "../helpers/documents";
import { buildPdf } from "../helpers/pdf";

watchFoldersForReal();

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

// A new watcher reports its whole folder once, 2 s after it starts, and that read of the folder
// once took a PDF still being copied as it stood (#4407).
test("a PDF copied in just after its folder is linked is read once it has finished, as one version", async () => {
  const folder = await createSourceFolder();
  await writeSourceFile(folder, "notes.md", "The harbour opened in spring.\n");
  const core = startCore(await createTempDataFolder(), { linkedFolders: { settleMs: 300 } });
  await linkAndProcess(core, folder);

  const bytes = Buffer.from(
    buildPdf(
      Array.from({ length: 40 }, (_, page) => ({
        lines: [`Page ${page + 1} says the tide was high.`],
      })),
    ),
  );
  const path = join(folder, "Tide.pdf");
  const half = Math.floor(bytes.length / 2);
  await writeFile(path, bytes.subarray(0, half));
  await sleep(4_000);
  const names = async () => (await core.listDocuments()).map((each) => each.name).sort();
  expect(await names()).toEqual(["notes"]);

  await appendFile(path, bytes.subarray(half));
  await expect.poll(names, { timeout: 10_000 }).toEqual(["Tide", "notes"]);
  const tide = (await core.listDocuments()).find((each) => each.name === "Tide");
  await sleep(2_000);
  const { versions } = await core.listVersions({ kind: "document", id: tide?.id ?? "" });
  expect(versions).toHaveLength(1);
}, 30_000);

// A save that replaces its file leaves the path empty for a moment, while the watcher waits on it.
test("a folder read while a known file is being replaced neither reads the path nor takes it as gone", async () => {
  const folder = await createSourceFolder();
  await writeSourceFile(folder, "Kept.md", "Kept.\n");
  await writeSourceFile(folder, "Fresh.md", "Fresh, still being written.\n");
  const row = { id: "folder", path: folder, paused: 0 };
  const replaced = { path: join(folder, "Replaced.pdf") };
  const kept = { path: join(folder, "Kept.md") };
  const known = new Map<string, { path: string }>();
  const found: Parameters<typeof walkLinkedFolderParts<typeof row, { path: string }>>[2]["found"] =
    new Map();
  const settling = new Set([replaced.path, join(folder, "Fresh.md")]);
  await walkLinkedFolderParts(row, [folder], {
    ignore: () => false,
    onlineOnly: { detectDataless: false },
    downloading: false,
    isClosed: () => false,
    documentsUnder: () => [replaced, kept],
    known,
    found,
    placeholders: new Map(),
    wasPlaceholder: new Set(),
    notRead: new Set(),
    scanned: new Set(),
    onUnreadable: () => undefined,
    onReadable: () => undefined,
    onRootUnreachable: () => undefined,
    settling: (path) => settling.has(path),
  });
  expect([...known.keys()]).toEqual([kept.path]);
  expect([...found.keys()]).toEqual([kept.path]);
});
