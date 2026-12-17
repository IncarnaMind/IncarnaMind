import { existsSync } from "node:fs";
import { mkdir, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Core } from "../../src/core";
import type { OwnAiRunner } from "../../src/core/adapters";
import type {
  ConversationFileSyncItem,
  ConversationFilesAdapter,
  ConversationFilesBounds,
} from "../../src/core/agents/conversationFilesAdapter";
import { CONVERSATION_INDEX_REL } from "../../src/core/agents/conversationFilesFormat";
import { ALL_SHARED_ID, type NoteRequestStart, type NoteTurnEvent } from "../../src/core/api";
import type { UnitsReadPace } from "../../src/core/documents/unitsInPages";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { CONVERSATION_KEY } from "../../src/main/conversationsFolder";
import { setMindScope } from "../../src/shared/mindScope";
import { buildAgentShim, startAgentsCore } from "./agents";
import { checkingModel } from "./checks";
import { blockedProbe, buildSyntheticLibrary } from "./conversationFilesScale";
import { createTempDataFolder } from "./core";
import { connectToMind } from "./mindClient";

/**
 * `beforeSync` runs as each layout reaches the store, before it writes, and `inSync` as the
 * store finds the folder; `installed` as the program's install is checked; `onRun` as the
 * program is started; `beforeClear`, `beforeTouch` and `beforeRecorded` as one conversation's
 * files are cleared, marked used, or the recorded ones are listed: a test holds a step there, or
 * looks at the folder.
 */
export interface ConversationFilesHooks {
  installed?: () => Promise<void>;
  /** `stopped` says when a removal told the layout to stop; a real write stops then. */
  beforeSync?: (key: string, indexText: string, stopped: () => boolean) => Promise<void>;
  /** As a layout's files and its path bindings are written. */
  afterSync?: (
    key: string,
    bindings: Readonly<Record<string, { documentId: string; contentHash: string }>>,
  ) => void;
  onEvicted?: (key: string) => void;
  /** Set, a layout reads every Document's text first and then waits here before it writes. */
  beforeWrite?: (key: string) => Promise<void>;
  /** As a conversation's files are marked to be cleared. */
  onMarkPendingClear?: (key: string) => void;
  /** Store writes started and not yet ended. */
  writing?: number;
  inSync?: () => Promise<void>;
  onRun?: (request: Parameters<OwnAiRunner["run"]>[0]) => void;
  /** As the program is about to answer: a test holds the run there, or looks at the folder. */
  beforeRunEnds?: (request: Parameters<OwnAiRunner["run"]>[0]) => Promise<void>;
  beforeClear?: (key: string) => Promise<void>;
  beforeTouch?: (key: string) => Promise<void>;
  beforeRecorded?: () => Promise<void>;
  /** As a layout reads a file's text to write it, by its path in the conversation's library. */
  onRead?: (relPath: string) => void;
  /** Before each part of a Document's copy read a part at a time, by its path (#4392). */
  onPart?: (relPath: string) => void;
}

/**
 * A conversation's folder in `dir`, by the app's own rule: a name that isn't a conversation key,
 * such as a folder of IncarnaMind's records or one a move kept, has none.
 */
export function conversationFolderIn(dir: string, key: string): string {
  if (!CONVERSATION_KEY.test(key)) {
    throw new Error("A conversation needs a folder of IncarnaMind's own.");
  }
  return join(dir, key);
}

/**
 * A core with conversation files on, a connected program whose consent is given, and a store on
 * a temporary folder that counts its layouts and the Document texts they read; the program
 * records when a request reaches it. Given the folders of one already started, it starts again
 * on them, as after a restart.
 */
export async function startConversationFilesCore(
  reopen: {
    dataDir?: string;
    conversationsDir?: string;
    stateFile?: string;
    bounds?: ConversationFilesBounds;
    hooks?: ConversationFilesHooks;
  } = {},
) {
  await buildAgentShim();
  // Not resolved: on Windows runners tmpdir() is the short 8.3 path the home guard allows.
  const conversationsDir = reopen.conversationsDir ?? (await createTempDataFolder());
  const folderOf = async (key: string) => {
    const dir = conversationFolderIn(conversationsDir, key);
    await mkdir(dir, { recursive: true });
    await hooks.inSync?.();
    return dir;
  };
  const probe = blockedProbe();
  const timing = { startedAt: 0, readyMs: 0, blockedMs: 0 };
  const counts = { reads: 0, syncs: 0, runs: 0 };
  const hooks: ConversationFilesHooks = reopen.hooks ?? {};
  const runner: OwnAiRunner = {
    installed: async () => {
      await hooks.installed?.();
      return true;
    },
    status: async () => ({ kind: "ready" }),
    choosesModes: () => true,
    folder: folderOf,
    purge: async () => true,
    async run(request) {
      counts.runs += 1;
      hooks.onRun?.(request);
      timing.readyMs = performance.now() - timing.startedAt;
      timing.blockedMs = probe.stopMs();
      request.started?.();
      await hooks.beforeRunEnds?.(request);
      return { kind: "finished", reply: "Ready." };
    },
  };
  const base = createConversationFilesStore({
    folderOf,
    conversationsRoot: () => conversationsDir,
    ...(reopen.stateFile && { stateFile: reopen.stateFile }),
    ...(reopen.bounds && { bounds: reopen.bounds }),
  });
  const store: ConversationFilesAdapter = {
    ...base,
    async sync(key, items, renderIndex, dir, nowMs, bindings, write) {
      counts.syncs += 1;
      hooks.writing = (hooks.writing ?? 0) + 1;
      try {
        await hooks.beforeSync?.(
          key,
          typeof renderIndex === "string" ? renderIndex : renderIndex(new Map()),
          () => write?.stopped?.() === true,
        );
        let counted: ConversationFileSyncItem[] = items.map((item) => {
          const paged = item.readContentInPages;
          return {
            ...item,
            readContent: () => {
              counts.reads += 1;
              hooks.onRead?.(item.relPath);
              return item.readContent();
            },
            ...(paged && {
              readContentInPages: async (pace: UnitsReadPace) => {
                const text = await paged({
                  ...pace,
                  yieldNow: async () => {
                    hooks.onPart?.(item.relPath);
                    await pace.yieldNow();
                  },
                });
                // One the source reads at once is read with `readContent`, which counts it.
                if (text !== undefined) {
                  counts.reads += 1;
                  hooks.onRead?.(item.relPath);
                }
                return text;
              },
            }),
          };
        });
        if (hooks.beforeWrite) {
          counted = await Promise.all(
            counted.map(async (item) => {
              if (item.listing) return item;
              const { readContentInPages, ...whole } = item;
              const paged = await readContentInPages?.({ yieldNow: async () => {} });
              const text = paged === undefined ? item.readContent() : paged;
              return text === null ? item : { ...whole, readContent: () => text };
            }),
          );
          await hooks.beforeWrite(key);
        }
        const written = await base.sync(key, counted, renderIndex, dir, nowMs, bindings, write);
        if (written) hooks.afterSync?.(key, bindings ?? {});
        return written;
      } finally {
        hooks.writing -= 1;
      }
    },
    evict(options) {
      return (
        base.evict?.({
          ...options,
          onEvicted: (key) => {
            hooks.onEvicted?.(key);
            options.onEvicted?.(key);
          },
        }) ?? Promise.resolve(0)
      );
    },
    ...(base.remove && {
      async remove(...args: Parameters<NonNullable<typeof base.remove>>) {
        hooks.writing = (hooks.writing ?? 0) + 1;
        try {
          await base.remove?.(...args);
        } finally {
          hooks.writing -= 1;
        }
      },
    }),
    clearAll: () => base.clearAll(),
    onDisk: () => base.onDisk?.() ?? Promise.resolve([]),
    markPendingClear(key) {
      hooks.onMarkPendingClear?.(key);
      return base.markPendingClear?.(key) ?? Promise.resolve();
    },
    async clear(key) {
      await hooks.beforeClear?.(key);
      return base.clear(key);
    },
    async touch(key, nowMs) {
      await hooks.beforeTouch?.(key);
      return base.touch?.(key, nowMs);
    },
    async recorded() {
      await hooks.beforeRecorded?.();
      return (await base.recorded?.()) ?? [];
    },
  };
  const { core, dataDir } = await startAgentsCore(
    checkingModel({}),
    { ownAi: runner, conversationFiles: true, conversationFilesStore: store },
    { modelSetUp: false, ...(reopen.dataDir && { dataDir: reopen.dataDir }) },
  );
  core.on("consent.requested", (request) => {
    void core.respondToConsent(request.requestId, true);
  });
  await core.setAgentsEnabled(true);
  const events: NoteTurnEvent[] = [];
  core.on("agents.noteTurn", (event) => events.push(event));
  const pairing =
    (await core.getAgents()).pairings[0] ??
    (
      await core.connectAgent({
        name: "Agent",
        client: "claude-code",
        folderIds: [ALL_SHARED_ID],
        propose: true,
      })
    ).pairing;
  return { core, dataDir, conversationsDir, events, pairing, probe, timing, counts, hooks, store };
}

/** The request's end, landed, failed or stopped. */
export function ended(
  core: Core,
  start: NoteRequestStart,
  events: NoteTurnEvent[],
): Promise<NoteTurnEvent> {
  if (start.kind !== "started" && start.kind !== "sent") {
    throw new Error(`Expected a started request, got ${start.kind}`);
  }
  const { turnId } = start;
  const isEnd = (event: NoteTurnEvent) =>
    event.turnId === turnId &&
    (event.state === "landed" || event.state === "failed" || event.state === "stopped");
  const seen = events.find(isEnd);
  if (seen) return Promise.resolve(seen);
  return new Promise<NoteTurnEvent>((resolve) => {
    const off = core.on("agents.noteTurn", (event) => {
      if (!isEnd(event)) return;
      off();
      resolve(event);
    });
  });
}

/** Six Documents in two Folders: the even ones in the first, named Report-n; the odd in the second. */
export async function startTypedNote(
  reopen: Parameters<typeof startConversationFilesCore>[0] = {},
) {
  const env = await startConversationFilesCore(reopen);
  const library = await buildSyntheticLibrary(
    env.core,
    env.dataDir,
    await createTempDataFolder(),
    6,
    2,
  );
  const mind = await env.core.createMind({ title: "Typed Note" });
  const [first, second] = library.folderIds;
  if (!first || !second) throw new Error("Expected two Folders");
  const scopeTo = async (folderId: string) => {
    const client = await connectToMind(env.core, mind.id);
    setMindScope(client.doc, { folderIds: [folderId], documentIds: [], tagIds: [] });
    await client.settled();
    client.doc.destroy();
  };
  /** The conversation folders that hold a laid-out index. */
  const laidOut = async () =>
    (await readdir(env.conversationsDir)).filter((name) =>
      existsSync(join(env.conversationsDir, name, CONVERSATION_INDEX_REL)),
    );
  const indexOf = (conversationId: string) =>
    readFile(join(env.conversationsDir, conversationId, CONVERSATION_INDEX_REL), "utf8");
  const send = async (words: string) => {
    const start = await env.core.askInNote({ mindId: mind.id, words });
    const end = await ended(env.core, start, env.events);
    if (end.state !== "landed") throw new Error(`Expected the request to land, got ${end.state}`);
    if (start.kind !== "started") throw new Error(`Expected a started request, got ${start.kind}`);
    return start.conversationId;
  };
  return { ...env, library, mind, folders: [first, second], scopeTo, laidOut, indexOf, send };
}
