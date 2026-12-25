/**
 * Two removals of one conversation folder at once (#1741): the start sweep, and the clear Local mode
 * asks for at the same start. Each step is held so the second reads the folder while the first is
 * half done, which used to put our list of the copies back after the first had removed it.
 */
import { existsSync, readdirSync } from "node:fs";
import { mkdir, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConversationFilesAdapter } from "../../src/core/agents/conversationFilesAdapter";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { MAX_UNSAFE_RECORD_SKIPS } from "../../src/main/conversationFilesEvict";
import { MANIFEST_FILE } from "../../src/main/conversationFilesIo";
import { createTempDataFolder } from "../helpers/core";

type Held = { arrived: Promise<void>; arrive(): void; released: Promise<void>; release(): void };

/** The library folder whose deleting, then listing, waits; each hold is used once. */
const holds = vi.hoisted(() => ({
  library: null as string | null,
  deleting: null as Held | null,
  listing: null as Held | null,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const waitAt = async (step: "deleting" | "listing", path: unknown) => {
    const held = holds[step];
    if (!held || String(path) !== holds.library) return;
    holds[step] = null;
    held.arrive();
    await held.released;
  };
  const rmdir: typeof actual.rmdir = async (path, ...rest) => {
    await waitAt("deleting", path);
    return actual.rmdir(path, ...rest);
  };
  const readdir = (async (path: string, options: never) => {
    if (holds.deleting === null) await waitAt("listing", path);
    return actual.readdir(path, options);
  }) as unknown as typeof actual.readdir;
  return { ...actual, rmdir, readdir, default: { ...actual, rmdir, readdir } };
});

function held(): Held {
  let arrive: () => void = () => undefined;
  let release: () => void = () => undefined;
  const arrived = new Promise<void>((done) => {
    arrive = done;
  });
  const released = new Promise<void>((done) => {
    release = done;
  });
  return { arrived, arrive, released, release };
}

afterEach(() => {
  Object.assign(holds, { library: null, deleting: null, listing: null });
});

/** One conversation's folder under `name`, laid out by an earlier run whose record is gone. */
async function leftUnder(name: string) {
  const root = await realpath(await createTempDataFolder());
  const stateFile = join(root, "conversation-files-dirs.json");
  const start = () =>
    createConversationFilesStore({
      folderOf: async (key) => {
        await mkdir(join(root, key), { recursive: true });
        return join(root, key);
      },
      conversationsRoot: () => root,
      stateFile,
    });
  await start().sync(
    "conversation-1",
    [
      {
        relPath: "Harbour/Berth 4 lease.md.txt",
        contentKey: "lease",
        readContent: () => "Berth 4 is private.",
      },
    ],
    "INDEX",
  );
  const folder = join(root, name);
  if (name !== "conversation-1") await rename(join(root, "conversation-1"), folder);
  await rm(stateFile);
  return { root, stateFile, folder, start };
}

const sweep = (store: ConversationFilesAdapter) =>
  store.evict?.({ nowMs: Date.now(), idleMs: 60 * 60 * 1000 });
const clearMoved = (store: ConversationFilesAdapter, folder: string) =>
  store.clearMoved?.("conversation-1", basename(folder));
const clearOne = (store: ConversationFilesAdapter) => store.clear("conversation-1");
const clearAll = (store: ConversationFilesAdapter) => store.clearAll();

type Removal = (store: ConversationFilesAdapter, folder: string) => Promise<unknown> | undefined;

/** Runs `second` while `first` is about to delete the library folder it has emptied. */
async function atOnce(
  store: ConversationFilesAdapter,
  folder: string,
  first: Removal,
  second: Removal,
) {
  const deleting = held();
  const listing = held();
  Object.assign(holds, { library: join(folder, "library"), deleting, listing });

  const one = first(store, folder);
  await deleting.arrived;
  const two = second(store, folder);
  // Never there when the second waits for the first, so this gives it time and goes on.
  await Promise.race([listing.arrived, new Promise((done) => setTimeout(done, 300))]);
  deleting.release();
  await one;
  listing.release();
  await two;
}

describe("two removals of one conversation folder at once (#1741)", () => {
  const moved = "conversation-1 (moved)";
  // protects=a folder two removals reach at once ends with nothing of ours, whichever comes first (#1741); fails_when=the second reads the folder before the first is done and writes our list of the copies back
  for (const [says, name, first, second] of [
    ["the start sweep, then a clear of a moved folder", moved, sweep, clearMoved],
    ["a clear of a moved folder, then the start sweep", moved, clearMoved, sweep],
    ["a clear of every folder, then of this one", "conversation-1", clearAll, clearOne],
    ["a clear of this folder, then of every one", "conversation-1", clearOne, clearAll],
  ] as const) {
    it(`leaves nothing of ours: ${says}`, async () => {
      const { folder, start } = await leftUnder(name);
      await atOnce(start(), folder, first, second);
      expect(existsSync(folder) ? readdirSync(folder) : []).toEqual([]);
    });
  }

  // protects=a clear that follows a checked link to a moved folder takes that folder's turn, not the link's (#1741); fails_when=the sweep reads the folder the link points to before that clear is done
  it("leaves nothing of ours: a clear through a link to a moved folder, then the start sweep", async () => {
    const { root, stateFile, folder, start } = await leftUnder(moved);
    const link = join(root, "conversation-1");
    await symlink(folder, link, "junction");
    const record = {
      folder: link,
      libraryDir: "library",
      fileCount: 1,
      totalBytes: 1,
      unsafeSkipCount: MAX_UNSAFE_RECORD_SKIPS - 1,
    };
    await writeFile(
      stateFile,
      JSON.stringify({ version: 1, conversations: { "conversation-1": record } }),
    );
    await atOnce(start(), folder, clearOne, sweep);
    expect(readdirSync(folder)).toEqual([]);
  });

  // protects=our list of the copies, left alone in a folder by an earlier version, goes at the next start (#1741); fails_when=the start sweep passes over a folder that holds only the list
  for (const name of ["conversation-1", moved]) {
    it(`removes a list left alone in "${name}" at the next start`, async () => {
      const { folder, start } = await leftUnder(name);
      await rm(join(folder, "library"), { recursive: true });
      expect(readdirSync(folder)).toEqual([MANIFEST_FILE]);

      await sweep(start());

      expect(readdirSync(folder)).toEqual([]);
    });
  }
});
