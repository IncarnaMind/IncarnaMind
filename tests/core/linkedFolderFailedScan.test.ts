import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { DATABASE_FILE } from "../../src/core/core/types";
import { openDatabase } from "../../src/core/storage";
import { createTempDataFolder, startCore } from "../helpers/core";
import { createSourceFolder, writeSourceFile } from "../helpers/documents";

// protects=a Linked folder whose files couldn't be stored for a while (a full disk) is looked through again by itself; fails_when=a scan that failed is dropped, so the folder says it is being looked through and its files are missing until the app is started again (#5195)
test("a Linked folder that couldn't be stored is looked through again once it can", async () => {
  const folder = await createSourceFolder();
  await writeSourceFile(folder, "Tides.md", "The harbour logged 53 high tides.\n");
  const dataDir = await createTempDataFolder();
  const core = startCore(dataDir, { linkedFolders: { retryMs: 50 } });
  const database = openDatabase(join(dataDir, DATABASE_FILE));
  database.run(
    `CREATE TRIGGER refused BEFORE INSERT ON documents
     BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END`,
  );
  const failed = vi.spyOn(console, "error").mockImplementation(() => undefined);

  await core.addLinkedFolder(folder);
  await vi.waitFor(() => expect(failed).toHaveBeenCalled());
  expect(await core.listDocuments()).toEqual([]);

  database.run("DROP TRIGGER refused");
  database.close();
  await vi.waitFor(async () => {
    expect((await core.listDocuments()).map((each) => [each.name, each.status])).toEqual([
      ["Tides", "ready"],
    ]);
    expect((await core.listLinkedFolders()).map((each) => each.status)).toEqual(["watching"]);
  });
});
