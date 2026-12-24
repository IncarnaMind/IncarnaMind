import { expect, test } from "vitest";
import * as Y from "yjs";
import {
  createHomeNoteStateReader,
  type HomeNoteReading,
  type HomeSharedContext,
} from "../../src/renderer/src/homeNoteStates";
import { type DecodedHomeSnapshot, decodeHomeSnapshot } from "../../src/renderer/src/noteState";

const NOTES = Array.from({ length: 40 }, (_, at) => ({ id: `note-${at}`, folderId: null }));
const READ_MS = 4;

const contextWith = (documents: HomeSharedContext["documents"]): HomeSharedContext => ({
  documents,
  keptCitationTexts: [],
  library: null,
});
const versionOf = (at: number) => contextWith([{ id: "report", contentHash: `h${at}` }]);
const nextTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** A reader of Notes that each take a while to read; a reading says which version it was read against. */
function slowReader(onChange: (states: ReadonlyMap<string, HomeNoteReading>) => void) {
  return createHomeNoteStateReader({
    readMindContents: async (ids) =>
      ids.map((mindId) => ({ mindId, state: new Uint8Array(), cellFigures: [], footing: [] })),
    decode: async () => {
      const read = async ({ documents }: HomeSharedContext) => {
        const until = performance.now() + READ_MS;
        while (performance.now() < until);
        return { health: documents?.[0]?.contentHash } as unknown as HomeNoteReading;
      };
      return {
        doc: new Y.Doc(),
        hasTables: false,
        read,
        dispose() {},
      } as unknown as DecodedHomeSnapshot;
    },
    onChange,
    onError: (error) => {
      throw error;
    },
  });
}

test("the window gets its turn while many Notes are read again (#4184)", async () => {
  let changes = 0;
  const reader = slowReader(() => {
    changes += 1;
  });
  reader.sync(NOTES, versionOf(0));
  await expect.poll(() => changes).toBe(1);

  reader.sync(NOTES, versionOf(1));
  let turns = 0;
  while (changes === 1) {
    await nextTask();
    turns += 1;
  }
  expect(turns).toBeGreaterThan(3);
  reader.dispose();
});

test("every Note is read again while the Documents go on changing", async () => {
  let latest: ReadonlyMap<string, HomeNoteReading> = new Map();
  const reader = slowReader((states) => {
    latest = states;
  });
  reader.sync(NOTES, versionOf(0));
  await expect.poll(() => latest.size).toBe(NOTES.length);

  let version = 0;
  const stillFirst = () => [...latest.values()].filter((each) => String(each.health) === "h0");
  while (stillFirst().length > 0 && version < 500) {
    version += 1;
    reader.sync(NOTES, versionOf(version));
    await nextTask();
  }
  expect(stillFirst()).toEqual([]);

  await expect
    .poll(() => new Set([...latest.values()].map((each) => String(each.health))))
    .toEqual(new Set([`h${version}`]));
  reader.dispose();
});

test("the Documents' versions are read once for all the Notes, not once for each", async () => {
  const doc = new Y.Doc();
  const state = Y.encodeStateAsUpdate(doc);
  const decoded = await Promise.all(
    NOTES.map(() => decodeHomeSnapshot({ state, cellFigures: [], footing: [] })),
  );
  let reads = 0;
  const documents = Array.from({ length: 100 }, (_, at) => ({
    id: `document-${at}`,
    get contentHash() {
      reads += 1;
      return `h${at}`;
    },
  }));
  for (const each of decoded) await each.read({ ...contextWith(documents), folderId: null });
  expect(reads).toBeLessThan(documents.length * 5);
  for (const each of decoded) each.dispose();
});
