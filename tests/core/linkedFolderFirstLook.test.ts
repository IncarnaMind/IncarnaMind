import { appendFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";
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
