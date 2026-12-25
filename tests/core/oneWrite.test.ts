/** What is one change to the User is one write: a stop leaves all of it or none (#5195). */
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import type { Core } from "../../src/core";
import { createMemoryKeychain, createTempDataFolder, startCore } from "../helpers/core";
import {
  addAndProcess,
  createSourceFolder,
  waitForProcessing,
  writeSourceFile,
} from "../helpers/documents";
import { type Stop, stopsDuring } from "../helpers/stops";

const paths = async (core: Core) => (await core.listDocuments()).map(({ path }) => path).sort();

const read = async (core: Core) => {
  await core.reconcileDocuments();
  await waitForProcessing(
    core,
    (await core.listDocuments()).map(({ id }) => id),
  );
};

/** What `look` finds in the next start after each of these stops, each kind once. */
async function found(stops: readonly Stop[], look: (core: Core) => Promise<unknown>) {
  const seen = new Set<string>();
  for (const stop of stops) {
    const core = startCore(stop.dataDir, { keychain: createMemoryKeychain() });
    seen.add(JSON.stringify(await look(core)));
    core.close();
  }
  return [...seen].map((each) => JSON.parse(each) as unknown);
}

describe("A change the app is stopped in", { timeout: 60_000 }, () => {
  // protects=a file taken as another's new version, and Undo of it, are there whole or not at all after a stop; fails_when=the added Document is removed or brought back in a write of its own
  test("a new version taken, and taken back, leaves both files or the one", async () => {
    const dataDir = await createTempDataFolder();
    const folder = await createSourceFolder();
    const keychain = createMemoryKeychain();
    const old = await writeSourceFile(folder, "Fees.md", "The fee is 4 crowns.");
    const draft = await writeSourceFile(folder, "Fees v2.md", "The fee is 5 crowns.");
    const core = startCore(dataDir, { keychain });
    const [report] = await addAndProcess(core, [old]);
    const [added] = await addAndProcess(core, [draft]);
    if (!report || !added) throw new Error("Not added.");
    const both = [old, draft].sort();

    const taking = await stopsDuring(dataDir, keychain, () =>
      core.makeNewVersion({ documentId: report.id, addedId: added.id }),
    );
    expect(await found(taking, paths)).toEqual([both, [draft]]);
    const back = await stopsDuring(dataDir, keychain, () =>
      core.takeBackNewVersion({ documentId: report.id, addedId: added.id, before: old }),
    );
    expect(await found(back, paths)).toEqual([[draft], both]);
    core.close();
  });

  // protects=a folder linked is there with its Folder and every file it brings filed in it, wherever the app stopped; fails_when=the Folder is made, or a found file filed, in a write after the one that stored it
  test("a folder linked has its Folder, with every file in it", async () => {
    const dataDir = await createTempDataFolder();
    const folder = await createSourceFolder();
    const keychain = createMemoryKeychain();
    for (const name of ["Fees.md", "Tides.md", "Berths.md"]) {
      await writeSourceFile(folder, join("Harbour", name), `The text of ${name}.`);
    }
    const core = startCore(dataDir, { keychain });
    const stops = await stopsDuring(dataDir, keychain, async () => {
      await core.addLinkedFolder(join(folder, "Harbour"));
      await read(core);
    });
    core.close();
    const seen = await found(stops, async (next) => {
      await read(next);
      const { groups, assignments } = await next.getLibrary();
      const nameOf = (id: string | null) => groups.find((each) => each.id === id)?.name ?? null;
      return {
        linked: (await next.listLinkedFolders()).length,
        folders: groups.map(({ name }) => name),
        filed: (await next.listDocuments())
          .map(({ id, name }) => [
            name,
            nameOf(assignments.find((each) => each.documentId === id)?.groupId ?? null),
          ])
          .sort(),
      };
    });
    expect(seen).toEqual([
      { linked: 0, folders: [], filed: [] },
      {
        linked: 1,
        folders: ["Harbour"],
        filed: [
          ["Berths", "Harbour"],
          ["Fees", "Harbour"],
          ["Tides", "Harbour"],
        ],
      },
    ]);
  });
});
