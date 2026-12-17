import { rename } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";
import { createTempDataFolder, startCore, watchFoldersForReal } from "../helpers/core";
import {
  createSourceFolder,
  linkAndProcess,
  waitForDocuments,
  writeSourceFile,
} from "../helpers/documents";

watchFoldersForReal();

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

// Its watcher stops once the folder can't be reached, and the library tries again only every
// 30 s: a folder renamed straight back waited for wherever that timer was (#4407).
test("a Linked folder renamed away and straight back is available again within seconds, not at the next 30-second retry", async () => {
  const parent = await createSourceFolder();
  const folder = join(parent, "Linked");
  await writeSourceFile(folder, "harbour.md", "The harbour opened in spring.\n");
  await writeSourceFile(folder, "tide.md", "The tide was high.\n");
  const core = startCore(await createTempDataFolder(), {
    linkedFolders: { settleMs: 300, retryMs: 30_000 },
  });
  await linkAndProcess(core, folder);

  const away = join(parent, "Away");
  await rename(folder, away);
  await waitForDocuments(core, (documents) =>
    expect(documents.map((each) => each.fileStatus)).toEqual(["unavailable", "unavailable"]),
  );
  await sleep(2_500);
  const back = performance.now();
  await rename(away, folder);
  await waitForDocuments(
    core,
    (documents) =>
      expect(documents.map((each) => each.fileStatus)).toEqual(["available", "available"]),
    20_000,
  );
  expect(performance.now() - back).toBeLessThan(8_000);
}, 60_000);
