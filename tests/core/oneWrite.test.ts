/** What is one change to the User is one write: a stop leaves all of it or none (#5195). */
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { type Core, MIND_SETTINGS_FIELD } from "../../src/core";
import { mindStyleOf } from "../../src/shared/mindStyle";
import { createMemoryKeychain, createTempDataFolder, startCore } from "../helpers/core";
import {
  addAndProcess,
  createSourceFolder,
  waitForProcessing,
  writeSourceFile,
} from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, writeMind } from "../helpers/minds";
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

  // protects=a folder unlinked goes with its files and its Folder, or is all still there, wherever the app stopped; fails_when=the Folder is unbound or taken away in a write after the one that unlinked it
  test("a folder unlinked goes with its Folder", async () => {
    const dataDir = await createTempDataFolder();
    const folder = await createSourceFolder();
    const keychain = createMemoryKeychain();
    await writeSourceFile(folder, join("Harbour", "2026", "Fees.md"), "The fee is 4 crowns.");
    const core = startCore(dataDir, { keychain });
    const { id } = await core.addLinkedFolder(join(folder, "Harbour"));
    await read(core);
    const all = async (next: Core) => ({
      linked: (await next.listLinkedFolders()).length,
      folders: (await next.getLibrary()).groups.map(({ name }) => name).sort(),
      files: (await next.listDocuments()).length,
    });
    const before = await all(core);
    expect(before).toMatchObject({ linked: 1, files: 1 });
    const stops = await stopsDuring(dataDir, keychain, () => core.removeLinkedFolder(id));
    core.close();
    expect(await found(stops, all)).toEqual([before, { linked: 0, folders: [], files: 0 }]);
  });

  // protects=a new Note and a Note's copy are there whole or not at all after a stop; fails_when=its words, or its style, are stored in a write after the one that made it
  test("a new Note, and a copy of it, are there whole or not at all", async () => {
    const dataDir = await createTempDataFolder();
    const keychain = createMemoryKeychain();
    const core = startCore(dataDir, { keychain });
    const large = { font: "serif", size: "large" } as const;
    await core.updateSettings({ user: { newMindStyle: large } });
    const notes = async (next: Core) => {
      const all = [];
      for (const { id, title } of await next.listMinds()) {
        const { doc, blocks } = await connectToMind(next, id);
        all.push([title, blocks.toJSON(), mindStyleOf(doc.getMap(MIND_SETTINGS_FIELD)).size]);
      }
      return all.sort();
    };

    const making = await stopsDuring(dataDir, keychain, () => core.createMind({ title: "Fees" }));
    const made = ["Fees", expect.any(String), "large"];
    expect(await found(making, notes)).toEqual([[], [made]]);
    const [fees] = await core.listMinds();
    if (!fees) throw new Error("No Note was made.");
    const client = await connectToMind(core, fees.id);
    writeMind(client, [note("The fee is 4 crowns.")]);
    await client.settled();
    const copying = await stopsDuring(dataDir, keychain, () => core.duplicateMind(fees.id));
    core.close();
    const whole = (title: string) => [title, expect.stringContaining("4 crowns"), "large"];
    expect(await found(copying, notes)).toEqual([
      [whole("Fees")],
      [whole("Fees (copy)"), whole("Fees")],
    ]);
  });
});
