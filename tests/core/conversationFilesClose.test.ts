import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Logger } from "../../src/core/adapters";
import type {
  ConversationFileSyncItem,
  ConversationFilesAdapter,
  ConversationFilesBounds,
} from "../../src/core/agents/conversationFilesAdapter";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { MANIFEST_FILE } from "../../src/main/conversationFilesIo";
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
  extra: { bounds?: ConversationFilesBounds; log?: Logger } = {},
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

describe("closing the app with conversation files being written (#1741)", () => {
  it("waits for the sweep already running, which takes nothing away once close has begun", async () => {
    const files = await conversationsRoot();
    await idleConversation(files);
    const before = snapshot(files.root);
    const held = makeGate();
    const entered = makeGate();
    const { store, sweep } = heldStore(files, held, entered);
    const core = startCore(await createTempDataFolder(), {
      conversationFiles: true,
      conversationFilesStore: store,
    });
    await entered.shut;

    const closing = core.close();
    held.open();
    await closing;
    const atClose = snapshot(files.root);
    await sweep();

    expect(snapshot(files.root)).toEqual(atClose);
    expect(atClose).toEqual(before);
  });

  it("holds close no longer than its limit when a write never settles, and logs it", async () => {
    const files = await conversationsRoot();
    await idleConversation(files);
    const warnings: string[] = [];
    const log: Logger = {
      info: () => undefined,
      warn: (event) => {
        warnings.push(event);
      },
      error: () => undefined,
    };
    const held = makeGate();
    const entered = makeGate();
    const { store, sweep } = heldStore(files, held, entered, { bounds: { closeMs: 50 }, log });
    const core = startCore(await createTempDataFolder(), {
      conversationFiles: true,
      conversationFilesStore: store,
      log,
    });
    await entered.shut;

    await core.close();
    expect(warnings).toContain("agents.conversationFiles.closeTimedOut");

    const atClose = snapshot(files.root);
    held.open();
    await sweep();
    expect(snapshot(files.root)).toEqual(atClose);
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
    const closing = store.close?.();
    held.open();
    await closing;
    await running;
    const late = await store.sync("conversation-2", items, "INDEX");

    expect(late).toBeUndefined();
    expect(reads).toBe(0);
    expect(snapshot(files.root)).toEqual(["conversation-1/"]);
  });

  it("takes away no copies once close has begun, whether waiting in line then or asked for after", async () => {
    const files = await conversationsRoot();
    await idleConversation(files);
    const before = snapshot(files.root);
    const held = makeGate();
    const entered = makeGate();
    const { store } = heldStore(files, held, entered);
    const removeBerth = () =>
      store.remove?.("conversation-1", ["Berth.md.txt"], [], () => "INDEX", "library");

    const running = store.sync("conversation-1", [fileItem("Tide.md.txt", "Tide table.")], "INDEX");
    await entered.shut;
    const waiting = removeBerth();
    const closing = store.close?.();
    held.open();
    await closing;
    await Promise.all([running, waiting, removeBerth()]);

    expect(snapshot(files.root)).toEqual(before);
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
          closing = store.close?.();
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
          closing = first.close?.();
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
