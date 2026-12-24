import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { chmod, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DATABASE_FILE } from "../../src/core";
import type { Logger } from "../../src/core/adapters";
import type {
  ConversationFileSyncItem,
  ConversationFilesAdapter,
} from "../../src/core/agents/conversationFilesAdapter";
import { openDatabase } from "../../src/core/storage";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { MANIFEST_FILE } from "../../src/main/conversationFilesIo";
import { createConversationFilesState } from "../../src/main/conversationFilesState";
import { targetOfFolder } from "../../src/main/conversationFilesTarget";
import {
  removeVerifiedSubfolder,
  verifyManifestOwnsDirWithIds,
} from "../../src/main/conversationFilesVerifiedRemove";
import { CONVERSATION_KEY } from "../../src/main/conversationsFolder";
import { createTempDataFolder, startCore } from "../helpers/core";

const TWO_HOURS_MS = 2 * 60 * 60 * 1000;

function makeGate() {
  let open: () => void = () => undefined;
  const shut = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { shut, open };
}

/** Every path under `root` with each file's text, read at once so nothing can change meanwhile. */
function snapshot(root: string): string[] {
  return (readdirSync(root, { recursive: true }) as string[]).sort().map((rel) => {
    const path = join(root, rel);
    return statSync(path).isFile() ? `${rel}: ${readFileSync(path, "utf8")}` : `${rel}/`;
  });
}

const fileItem = (
  relPath: string,
  text: string,
  onRead?: () => void,
): ConversationFileSyncItem => ({
  relPath,
  contentKey: text,
  readContent: () => {
    onRead?.();
    return text;
  },
});

/** The conversations root as the app keeps it, its record of each conversation's files inside. */
async function conversationsRoot() {
  const root = await createTempDataFolder();
  const folderOf = async (key: string) => {
    const dir = join(root, key);
    await mkdir(dir, { recursive: true });
    return dir;
  };
  const stateFile = join(root, "conversation-files-dirs.json");
  return { root, folderOf, stateFile };
}

/**
 * A store on `root` whose first look at the conversations root waits for `held`, and the sweep the
 * core starts with it.
 */
function heldStore(
  files: Awaited<ReturnType<typeof conversationsRoot>>,
  held: ReturnType<typeof makeGate>,
  entered: ReturnType<typeof makeGate>,
  extra: { log?: Logger } = {},
) {
  let first = true;
  const store = createConversationFilesStore({
    folderOf: files.folderOf,
    conversationsRoot: async () => {
      if (first) {
        first = false;
        entered.open();
        await held.shut;
      }
      return files.root;
    },
    stateFile: files.stateFile,
    ...extra,
  });
  let sweep: Promise<number> = Promise.resolve(0);
  const watched: ConversationFilesAdapter = {
    ...store,
    evict: (options) => {
      sweep = store.evict?.(options) ?? Promise.resolve(0);
      return sweep;
    },
  };
  return { store: watched, sweep: () => sweep };
}

/** One conversation laid out two hours ago, so the sweep at the next start takes it away. */
async function idleConversation(files: Awaited<ReturnType<typeof conversationsRoot>>) {
  const earlier = createConversationFilesStore({
    folderOf: files.folderOf,
    conversationsRoot: () => files.root,
    stateFile: files.stateFile,
  });
  await earlier.sync(
    "conversation-1",
    [fileItem("Berth.md.txt", "Berth 4 shore power cost £2.4 million.")],
    "INDEX",
    undefined,
    Date.now() - TWO_HOURS_MS,
  );
}

/**
 * A data folder whose database has a Note's conversation of this id, as a Send leaves it: files
 * with no conversation are typing's, and the next start removes them (#4392).
 */
async function dataWithConversation(conversationId: string): Promise<string> {
  const dataDir = await createTempDataFolder();
  startCore(dataDir).close();
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  const at = new Date().toISOString();
  try {
    db.run(
      `INSERT INTO own_ai_conversations (id, mind_id, pairing_id, session_id, created_at, updated_at)
       VALUES (?, 'mind-1', 'pairing-1', 'session-1', ?, ?)`,
      [conversationId, at, at],
    );
  } finally {
    db.close();
  }
  return dataDir;
}

describe("closing the app with conversation files being written (#1741)", () => {
  it("waits for the sweep already running, which takes nothing away once close has begun", async () => {
    const files = await conversationsRoot();
    await idleConversation(files);
    const before = snapshot(files.root);
    const held = makeGate();
    const entered = makeGate();
    const { store, sweep } = heldStore(files, held, entered);
    const core = startCore(await dataWithConversation("conversation-1"), {
      conversationFilesStore: store,
    });
    await entered.shut;

    const closing = core.closingFiles();
    held.open();
    await closing;
    core.close();
    const atClose = snapshot(files.root);
    await sweep();

    expect(snapshot(files.root)).toEqual(atClose);
    expect(atClose).toEqual(before);
  });

  it("stops a layout running when the store closes, and lays out none asked for after", async () => {
    const files = await conversationsRoot();
    const held = makeGate();
    const entered = makeGate();
    const { store } = heldStore(files, held, entered);
    let reads = 0;
    const items = [fileItem("Berth.md.txt", "Berth 4.", () => (reads += 1))];

    const running = store.sync("conversation-1", items, "INDEX");
    await entered.shut;
    store.close?.();
    held.open();
    await store.settled?.();
    await running;
    const late = await store.sync("conversation-2", items, "INDEX");

    expect(late).toBeUndefined();
    expect(reads).toBe(0);
    expect(snapshot(files.root)).toEqual(["conversation-1/"]);
  });

  it("finishes a removal waiting in line when closing begins, and one asked for after", async () => {
    const files = await conversationsRoot();
    await idleConversation(files);
    const held = makeGate();
    const entered = makeGate();
    const { store } = heldStore(files, held, entered);
    const removeBerth = () =>
      store.remove?.("conversation-1", ["Berth.md.txt"], [], () => "INDEX", "library");
    const berth = join(files.root, "conversation-1", "library", "Berth.md.txt");

    const running = store.sync("conversation-1", [fileItem("Tide.md.txt", "Tide table.")], "INDEX");
    await entered.shut;
    const waiting = removeBerth();
    store.close?.();
    const after = removeBerth();
    held.open();
    await store.settled?.();
    const atSettled = snapshot(files.root);
    await Promise.all([running, waiting, after]);

    expect(existsSync(berth)).toBe(false);
    expect(snapshot(files.root)).toEqual(atSettled);
  });

  it("reads no more of the Library once the store closes between two of its files", async () => {
    const files = await conversationsRoot();
    const store = createConversationFilesStore({
      folderOf: files.folderOf,
      conversationsRoot: () => files.root,
      stateFile: files.stateFile,
    });
    let closing: Promise<void> | undefined;
    const read: string[] = [];
    const busyFor = (ms: number) => {
      const until = performance.now() + ms;
      while (performance.now() < until) {}
    };
    const items = [
      fileItem("Berth.md.txt", "Berth 4.", () => {
        read.push("Berth");
        // Long enough that the layout gives way before the next file, which is when the app closes.
        busyFor(20);
        setImmediate(() => {
          store.close?.();
          closing = store.settled?.() ?? Promise.resolve();
        });
      }),
      fileItem("Tide.md.txt", "Tide table.", () => read.push("Tide")),
    ];

    await store.sync("conversation-1", items, "INDEX");
    await closing;

    expect(closing).toBeDefined();
    expect(read).toEqual(["Berth"]);
  });

  it("finishes at the next start a layout close stopped part way, and removes what a cut-off write left", async () => {
    const files = await conversationsRoot();
    const first = createConversationFilesStore({
      folderOf: files.folderOf,
      conversationsRoot: () => files.root,
      stateFile: files.stateFile,
    });
    let closing: Promise<void> | undefined;
    const library = (closes: boolean) => [
      fileItem("Berth.md.txt", "Berth 4.", () => {
        if (!closes) return;
        const until = performance.now() + 20;
        while (performance.now() < until) {}
        setImmediate(() => {
          first.close?.();
          closing = first.settled?.() ?? Promise.resolve();
        });
      }),
      fileItem("Tide.md.txt", "Tide table."),
    ];
    await first.sync("conversation-1", library(true), "INDEX");
    await closing;
    const tide = join(files.root, "conversation-1", "library", "Tide.md.txt");
    expect(existsSync(tide)).toBe(false);
    // As a write cut off by quitting leaves them, from another run of the app and from this one.
    const earlierRun = 99_999_999;
    const leftState = `${files.stateFile}.${earlierRun}.4.tmp`;
    const leftManifest = join(files.root, "conversation-1", `${MANIFEST_FILE}.${earlierRun}.5.tmp`);
    const ownWrite = `${files.stateFile}.${process.pid}.6.tmp`;
    for (const path of [leftState, leftManifest, ownWrite]) await writeFile(path, "{");

    const next = createConversationFilesStore({
      folderOf: files.folderOf,
      conversationsRoot: () => files.root,
      stateFile: files.stateFile,
    });
    await next.sync("conversation-1", library(false), "INDEX");

    expect(readFileSync(tide, "utf8")).toContain("Tide table.");
    expect(existsSync(leftState)).toBe(false);
    expect(existsSync(leftManifest)).toBe(false);
    expect(existsSync(ownWrite)).toBe(true);
  });

  it("takes away what a cut-off write left when the sweep at the next start removes the conversation", async () => {
    const files = await conversationsRoot();
    await idleConversation(files);
    const left = join(files.root, "conversation-1", `${MANIFEST_FILE}.99999999.2.tmp`);
    await writeFile(left, "{");
    const next = createConversationFilesStore({
      folderOf: files.folderOf,
      conversationsRoot: () => files.root,
      stateFile: files.stateFile,
    });

    expect(await next.evict?.({ nowMs: Date.now(), idleMs: 60 * 60 * 1000 })).toBe(1);
    expect(existsSync(left)).toBe(false);
  });
});

/** A store on `files` whose every look for a conversation's folder waits for `held`. */
function folderHeldStore(
  files: Awaited<ReturnType<typeof conversationsRoot>>,
  held: ReturnType<typeof makeGate>,
  entered: ReturnType<typeof makeGate>,
) {
  return createConversationFilesStore({
    folderOf: async (key) => {
      entered.open();
      await held.shut;
      return files.folderOf(key);
    },
    conversationsRoot: () => files.root,
    stateFile: files.stateFile,
  });
}

/** Conversations laid out now, each with one file, by a store that is then let go. */
async function laidOut(files: Awaited<ReturnType<typeof conversationsRoot>>, keys: string[]) {
  const earlier = createConversationFilesStore({
    folderOf: files.folderOf,
    conversationsRoot: () => files.root,
    stateFile: files.stateFile,
  });
  for (const key of keys) {
    await earlier.sync(key, [fileItem("Secret.md.txt", "Berth 4 is private.")], "INDEX");
  }
  return keys.map((key) => join(files.root, key, "library", "Secret.md.txt"));
}

const nextStart = (files: Awaited<ReturnType<typeof conversationsRoot>>) =>
  createConversationFilesStore({
    folderOf: files.folderOf,
    conversationsRoot: () => files.root,
    stateFile: files.stateFile,
  });

describe("removing conversation files when the app quits (#1741)", () => {
  it("removes the files when Local mode is turned on just before the quit", async () => {
    const files = await conversationsRoot();
    const [secret] = await laidOut(files, ["conversation-1"]);
    // The switch off, as most launches are: the store is wired all the same, to remove files.
    const store = nextStart(files);
    const core = startCore(await createTempDataFolder(), { conversationFilesStore: store });
    // The sweep the core starts with is over, so nothing else holds the quit.
    for (let running = store.settled?.(); running; running = store.settled?.()) await running;

    const turnedOn = core.setLocalOnly(true);
    await core.closingFiles();
    expect(existsSync(secret as string)).toBe(false);
    core.close();
    await turnedOn.catch(() => undefined);
  });

  it("finishes a clear asked for once closing began, for a folder the record never listed", async () => {
    const files = await conversationsRoot();
    const [secret] = await laidOut(files, ["conversation-1"]);
    await rm(files.stateFile);
    const store = nextStart(files);

    await store.markPendingClear?.("conversation-1");
    store.close?.();
    const cleared = store.clear("conversation-1");
    await store.settled?.();

    expect(existsSync(secret as string)).toBe(false);
    await cleared;
  });

  it("finishes every clear of more conversations than are cleared at once", async () => {
    const files = await conversationsRoot();
    const keys = Array.from({ length: 10 }, (_, index) => `conversation-${index + 1}`);
    const secrets = await laidOut(files, keys);
    const store = nextStart(files);

    const cleared = keys.map(async (key) => {
      await store.markPendingClear?.(key);
      await store.clear(key);
    });
    store.close?.();
    await store.settled?.();

    expect(secrets.filter((path) => existsSync(path))).toEqual([]);
    await Promise.all(cleared);
  });

  it("waits for a listing of the laid-out conversations under way, which changes nothing after", async () => {
    const files = await conversationsRoot();
    await laidOut(files, ["conversation-1"]);
    const left = `${files.stateFile}.99999999.3.tmp`;
    await writeFile(left, "{");
    const store = nextStart(files);

    const listing = store.laidOut?.();
    store.close?.();
    await store.settled?.();
    const atSettled = snapshot(files.root);
    await listing;

    expect(snapshot(files.root)).toEqual(atSettled);
    expect(await store.laidOut?.()).toEqual([]);
  });

  it("waits for a conversation's folder being found, and finds none once closing began", async () => {
    const files = await conversationsRoot();
    const held = makeGate();
    const entered = makeGate();
    const store = folderHeldStore(files, held, entered);

    let found = false;
    const finding = store.resolveTarget?.("conversation-late").then(() => {
      found = true;
    });
    await entered.shut;
    store.close?.();
    const settled = store.settled?.();
    held.open();
    await settled;
    const atSettled = snapshot(files.root);
    expect(found).toBe(true);
    await finding;

    expect(snapshot(files.root)).toEqual(atSettled);
    expect(await store.resolveTarget?.("conversation-later")).toBeNull();
    expect(existsSync(join(files.root, "conversation-later"))).toBe(false);
  });

  it("does nothing to the files when a folder lookup comes back after closing began", async () => {
    const files = await conversationsRoot();
    await laidOut(files, ["conversation-1"]);
    const left = `${files.stateFile}.99999999.3.tmp`;
    await writeFile(left, "{");
    const held = makeGate();
    const entered = makeGate();
    const store = folderHeldStore(files, held, entered);

    const finding = store.resolveTarget?.("conversation-1");
    await entered.shut;
    store.close?.();
    held.open();

    expect(await finding).toBeNull();
    expect(existsSync(left)).toBe(true);
  });

  it("reads nothing from the closed database for a listing still under way when the core closes", async () => {
    const files = await conversationsRoot();
    await laidOut(files, ["conversation-1"]);
    const warnings: string[] = [];
    const log: Logger = {
      info: () => undefined,
      warn: (event) => {
        warnings.push(event);
      },
      error: () => undefined,
    };
    const store = nextStart(files);
    const core = startCore(await createTempDataFolder(), {
      conversationFilesStore: store,
      log,
    });

    core.close();
    await store.settled?.();
    await new Promise((done) => setTimeout(done, 20));

    expect(warnings).not.toContain("agents.conversationFiles.startPassFailed");
  });

  it("marks what a removal left at the quit's limit, and the next start removes it with the switch off", async () => {
    const files = await conversationsRoot();
    await idleConversation(files);
    const held = makeGate();
    const entered = makeGate();
    const { store } = heldStore(files, held, entered);
    const berth = join(files.root, "conversation-1", "library", "Berth.md.txt");

    const removing = store.remove?.(
      "conversation-1",
      ["Berth.md.txt"],
      [],
      () => "INDEX",
      "library",
    );
    await entered.shut;
    store.close?.();
    await store.markUnfinished?.();
    expect(existsSync(berth)).toBe(true);

    expect(await nextStart(files).evict?.({ nowMs: Date.now(), idleMs: TWO_HOURS_MS * 10 })).toBe(
      1,
    );
    expect(existsSync(berth)).toBe(false);
    held.open();
    // Gone at the next start, the folder these were working on is no longer there for them.
    await Promise.allSettled([removing]);
  });
});

describe("the start sweep and a folder named as no conversation is (#1741)", () => {
  for (const localOnly of [false, true]) {
    for (const switchOn of [false, true]) {
      it(`removes our copies from "conversation-1 (moved)" and keeps one not ours (Local mode ${localOnly ? "on" : "off"}, switch ${switchOn ? "on" : "off"})`, async () => {
        const files = await conversationsRoot();
        await laidOut(files, ["conversation-1"]);
        const moved = join(files.root, "conversation-1 (moved)");
        await rename(join(files.root, "conversation-1"), moved);
        await rm(files.stateFile);
        const notOurs = join(files.root, "conversation-2 (moved)");
        await mkdir(notOurs);
        await writeFile(join(notOurs, "Notes.txt"), "Mine.");
        const dataFolder = await createTempDataFolder();
        if (localOnly) {
          const before = startCore(dataFolder);
          await before.setLocalOnly(true);
          before.close();
        }
        // As the program runner does, which has no folder for a name that is no conversation key.
        const store = createConversationFilesStore({
          folderOf: (key) => {
            if (!CONVERSATION_KEY.test(key)) throw new Error("Not a conversation key.");
            return files.folderOf(key);
          },
          conversationsRoot: () => files.root,
          stateFile: files.stateFile,
        });
        const core = startCore(dataFolder, {
          conversationFilesStore: store,
        });
        try {
          const left = () => (existsSync(moved) ? readdirSync(moved, { recursive: true }) : []);
          await expect.poll(left, { timeout: 5_000 }).toEqual([]);
          expect(readFileSync(join(notOurs, "Notes.txt"), "utf8")).toBe("Mine.");
        } finally {
          await core.closingFiles();
          core.close();
        }
      });
    }
  }
});

it("a Clear that comes while the start sweep removes the same folder leaves nothing of ours, and doesn't fail (#1741)", async () => {
  // How far the sweep is when the Clear comes, in turns of the event loop.
  for (let turns = 0; turns < 24; turns++) {
    const files = await conversationsRoot();
    await laidOut(files, ["conversation-1"]);
    const moved = join(files.root, "conversation-1 (moved)");
    await rename(join(files.root, "conversation-1"), moved);
    await rm(files.stateFile);
    const store = nextStart(files);
    const sweeping = store.evict?.({ nowMs: Date.now(), idleMs: TWO_HOURS_MS });
    for (let turn = 0; turn < turns; turn++) await new Promise((next) => setImmediate(next));
    await store.clearAll?.();
    await sweeping;
    expect(existsSync(moved) ? readdirSync(moved) : [], `after ${turns} turns`).toEqual([]);
  }
});

describe("a conversation's folder looked up as the store closes (#1741)", () => {
  it("gives no folder once closed, after any of the lookup's steps", async () => {
    const files = await conversationsRoot();
    const folder = await files.folderOf("conversation-1");
    const state = createConversationFilesState(files.stateFile);
    let looked = 0;
    const steps = async (closedAfter: number) => {
      looked = 0;
      return targetOfFolder("conversation-1", folder, files.root, state, () => {
        looked += 1;
        return looked > closedAfter;
      });
    };
    expect(await steps(Number.POSITIVE_INFINITY)).not.toBeNull();
    const all = looked;
    for (let closedAfter = 0; closedAfter < all; closedAfter++) {
      expect(await steps(closedAfter)).toBeNull();
    }
    expect(all).toBe(6);
  });

  it("skips removing a verified subfolder when unlinking a mirrored file fails with a non-ENOENT error", async () => {
    const files = await conversationsRoot();
    const earlier = createConversationFilesStore({
      folderOf: files.folderOf,
      conversationsRoot: () => files.root,
      stateFile: files.stateFile,
    });
    await earlier.sync(
      "conversation-1",
      [fileItem("a/One.md.txt", "First file."), fileItem("b/Two.md.txt", "Second file.")],
      "INDEX",
      undefined,
      Date.now() - TWO_HOURS_MS,
    );
    const folder = join(files.root, "conversation-1");
    const manifest = JSON.parse(readFileSync(join(folder, MANIFEST_FILE), "utf8"));
    const verified = await verifyManifestOwnsDirWithIds(folder, manifest);
    if (!verified) throw new Error("Expected verified mirrored folder.");
    const first = verified.files.find((each) => each.rel.includes("/"));
    const second = verified.files.find((each) => each.rel.includes("/") && each.rel !== first?.rel);
    if (!first || !second) throw new Error("Missing verified subdir files.");
    const lockedDir = join(first.absPath, "..");
    await chmod(lockedDir, 0o500);
    try {
      expect(await removeVerifiedSubfolder(folder, verified)).toBe("skipped");
      expect(existsSync(first.absPath)).toBe(true);
      expect(existsSync(second.absPath)).toBe(true);
    } finally {
      await chmod(lockedDir, 0o700);
    }
  });
});
