/**
 * A Library, two connected programs and their Note conversations with the conversation-files
 * switch on (#4392), driven only through the core's public interface, for the model-based test of
 * the rule that a conversation's folder holds exactly what its program may read now.
 */
import { mkdir, readdir, readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import type { Core } from "../../src/core";
import type { Logger, OwnAiRunner } from "../../src/core/adapters";
import { ALL_SHARED_ID, type NoteRequestStart, type NoteTurnEvent } from "../../src/core/api";
import { NotFoundError } from "../../src/core/errors";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { agentsAdapter } from "./agents";
import { conversationFolderIn } from "./conversationFilesCore";
import { createTempDataFolder, startCore } from "./core";

type RunRequest = Parameters<OwnAiRunner["run"]>[0];
type RunEnd = Awaited<ReturnType<OwnAiRunner["run"]>>;

/** What a run saw on disk when it started, and the one file it says it read. */
export interface RunSeen {
  readonly conversationKey: string;
  readonly mindId: string;
  readonly folder: string;
  readonly files: ReadonlyMap<string, string>;
  readonly readRel: string | null;
}

/** Holds a run at its start until the test lets it go or stops it. */
export interface RunGate {
  readonly entered: Promise<RunSeen>;
  release(): void;
  /** Withdraws a gate no run took, as when the request was refused. */
  cancel(): void;
}

export interface World {
  core: Core;
  readonly dataDir: string;
  readonly conversationsDir: string;
  readonly stateFile: string;
  readonly events: NoteTurnEvent[];
  readonly seen: RunSeen[];
  /** Pairing ids whose consent requests are declined. */
  readonly declined: Set<string>;
  /** Every warning and error the core and the store logged. */
  readonly logged: { level: "warn" | "error"; event: string }[];
  /** Conversations whose copies a removal took away, in the order the removals began. */
  readonly removed: string[];
  /** Conversations whose copies were cleared whole, in the order the clears began. */
  readonly cleared: string[];
  /** The next run waits here instead of finishing at once. */
  gateNext(): RunGate;
  /** Picks which mirrored file a run reports reading, from the files it found. */
  pickRead: (files: readonly string[]) => string | null;
  /** Store faults, kept across a restart until the test turns them off. */
  readonly faults: {
    /** Clears wait here, never run, and fail when the app quits. */
    holdClears: boolean;
    /** A clear asked for is lost, as a removal running meanwhile could overwrite it. */
    dropMarks: boolean;
    /** The next layout waits at its write until `releaseSync`, or until it is told to stop. */
    holdNextSync: boolean;
    /** Each removal of copies waits this long before it starts, as on a slow disk. */
    removeDelayMs: number;
    /** Each removal of copies waits before it starts until `releaseRemoves`. */
    holdRemoves: boolean;
    /** Each removal of copies fails, as a disk that refuses the write would. */
    failRemoves: boolean;
    /** Each clear fails, as a disk that refuses the write would. */
    failClears: boolean;
    /** Conversations whose removals and clears fail, as folders the disk refuses would. */
    refusing: Set<string>;
  };
  /** How many clears are waiting under `holdClears`. */
  heldClears(): number;
  /** Whether a layout waits under `holdNextSync`. */
  syncHeld(): boolean;
  /** How many layouts wait under `holdNextSync`. */
  syncsHeld(): number;
  /** Lets the layouts held by `holdNextSync` write. */
  releaseSync(): void;
  /** Lets the removals held by `holdRemoves` start. */
  releaseRemoves(): void;
  /** Closes the core, waits for its store, runs `between`, then starts the core again. */
  restart(between?: () => Promise<void>): Promise<void>;
  close(): Promise<void>;
}

/**
 * What `read` gives, or null once its path is gone. Windows refuses to open a file or folder with
 * EPERM while its removal is under way, so there a refusal is read again until it settles (#1741).
 */
async function unlessGone<T>(read: () => Promise<T>): Promise<T | null> {
  const giveUpAt = Date.now() + 2_000;
  for (;;) {
    try {
      return await read();
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (code === "ENOENT") return null;
      const settling = process.platform === "win32" && code === "EPERM";
      if (!settling || Date.now() > giveUpAt) throw error;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
}

/**
 * Every file under `dir`, by POSIX path relative to `root`, with its text. The store writes its
 * record through a temporary file it renames at once, and clears a folder whole while it is read,
 * so a file or folder gone in between is left out.
 */
export async function filesUnder(root: string, dir: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const walk = async (at: string) => {
    const entries = await unlessGone(() => readdir(at, { withFileTypes: true }));
    for (const entry of entries ?? []) {
      const path = join(at, entry.name);
      if (entry.isDirectory()) {
        await walk(path);
        continue;
      }
      const text = await unlessGone(() => readFile(path, "utf8"));
      if (text !== null) out.set(relative(root, path).split(sep).join("/"), text);
    }
  };
  await walk(dir);
  return out;
}

export async function startWorld(
  reuse?: Partial<Pick<World, "dataDir" | "conversationsDir" | "stateFile">>,
): Promise<World> {
  const dataDir = reuse?.dataDir ?? (await createTempDataFolder());
  const base = reuse?.conversationsDir ?? (await createTempDataFolder());
  const conversationsDir =
    reuse?.conversationsDir ?? join(base, "c".repeat(Math.max(1, 77 - base.length)));
  const stateFile = reuse?.stateFile ?? join(dataDir, "conversation-files-dirs.json");
  const events: NoteTurnEvent[] = [];
  const seen: RunSeen[] = [];
  const declined = new Set<string>();
  const logged: World["logged"] = [];
  const log: Logger = {
    info: () => undefined,
    warn: (event) => logged.push({ level: "warn", event }),
    error: (event) => logged.push({ level: "error", event }),
  };
  const gates: { entered: (seen: RunSeen) => void; released: Promise<void> }[] = [];
  const held: ((error: Error) => void)[] = [];
  const quit = () => new Error("The app quit before the clear ran.");
  // A clear queued behind a failed one starts while the app quits; it fails as the held ones did.
  let quitting = false;
  const heldSyncs = new Set<() => void>();
  const heldRemoves: (() => void)[] = [];
  const folderOf = async (key: string) => {
    const dir = conversationFolderIn(conversationsDir, key);
    await mkdir(dir, { recursive: true });
    return dir;
  };
  const world: World = {
    core: undefined as unknown as Core,
    dataDir,
    conversationsDir,
    stateFile,
    events,
    seen,
    declined,
    logged,
    removed: [],
    cleared: [],
    pickRead: (files) => files[0] ?? null,
    gateNext() {
      let entered: (seen: RunSeen) => void = () => undefined;
      let release: () => void = () => undefined;
      const enteredP = new Promise<RunSeen>((resolve) => {
        entered = resolve;
      });
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      const gate = { entered, released };
      gates.push(gate);
      return {
        entered: enteredP,
        release,
        cancel: () => {
          const at = gates.indexOf(gate);
          if (at !== -1) gates.splice(at, 1);
          release();
        },
      };
    },
    faults: {
      holdClears: false,
      dropMarks: false,
      holdNextSync: false,
      removeDelayMs: 0,
      holdRemoves: false,
      failRemoves: false,
      failClears: false,
      refusing: new Set(),
    },
    heldClears: () => held.length,
    syncHeld: () => heldSyncs.size > 0,
    syncsHeld: () => heldSyncs.size,
    releaseSync() {
      const releases = [...heldSyncs];
      heldSyncs.clear();
      for (const release of releases) release();
    },
    releaseRemoves() {
      for (const release of heldRemoves.splice(0)) release();
    },
    async restart(between) {
      quitting = true;
      for (const fail of held.splice(0)) fail(quit());
      await world.core.closingFiles();
      world.core.close();
      await settled();
      quitting = false;
      await between?.();
      world.core = await launch();
    },
    async close() {
      await world.core.closingFiles();
      world.core.close();
      await settled();
    },
  };
  const runner: OwnAiRunner = {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    choosesModes: () => false,
    folder: folderOf,
    purge: async () => true,
    async run(request: RunRequest): Promise<RunEnd> {
      request.started?.();
      const key = request.conversation?.key ?? "";
      const folder = key ? await folderOf(key) : conversationsDir;
      const files = await filesUnder(folder, folder);
      const mindId = request.prompt.match(/mindId: ([^)\s]+)\)/)?.[1] ?? "";
      const copies = [...files.keys()].filter(
        (rel) => rel.endsWith(".txt") && !rel.endsWith("/INDEX.txt"),
      );
      const readRel = world.pickRead(copies.sort());
      if (readRel) {
        request.progress?.({
          kind: "own",
          id: "model-read",
          action: { kind: "read", value: readRel, inFolder: true },
          state: "done",
        });
      }
      const at: RunSeen = { conversationKey: key, mindId, folder, files, readRel };
      seen.push(at);
      const gate = gates.shift();
      if (gate) {
        gate.entered(at);
        await Promise.race([
          gate.released,
          new Promise<void>((resolve) => {
            if (request.signal?.aborted) resolve();
            request.signal?.addEventListener("abort", () => resolve(), { once: true });
          }),
        ]);
      }
      return { kind: "finished", reply: request.signal?.aborted ? "" : "Done." };
    },
  };
  const writing = new Set<Promise<unknown>>();
  const tracked = <T>(work: Promise<T>): Promise<T> => {
    writing.add(work);
    const done = () => writing.delete(work);
    work.then(done, done);
    return work;
  };
  /** A closed core's store finishes the write it is in; the test's folders go only after it. */
  const settled = async () => {
    while (writing.size > 0) await Promise.allSettled([...writing]);
  };
  const launch = async (): Promise<Core> => {
    const real = createConversationFilesStore({
      folderOf,
      conversationsRoot: () => conversationsDir,
      stateFile,
      log,
    });
    const store: typeof real = {
      ...real,
      sync: async (...args) => {
        if (world.faults.holdNextSync) {
          world.faults.holdNextSync = false;
          // A real write stops at its next step once told to; the held one lets go then too.
          const stopped = args[6]?.stopped;
          await new Promise<void>((resolve) => {
            heldSyncs.add(resolve);
            const told = setInterval(() => {
              if (!heldSyncs.has(resolve)) clearInterval(told);
              else if (stopped?.()) {
                heldSyncs.delete(resolve);
                resolve();
              }
            }, 10);
          });
        }
        return tracked(real.sync(...args));
      },
      clear: (key) => {
        world.cleared.push(key);
        if (world.faults.failClears || world.faults.refusing.has(key))
          return Promise.reject(new Error("The disk refused the clear."));
        return world.faults.holdClears
          ? quitting
            ? Promise.reject(quit())
            : new Promise<void>((_, reject) => held.push(reject))
          : tracked(real.clear(key));
      },
      ...(real.markPendingClear && {
        markPendingClear: (key: string) =>
          world.faults.dropMarks
            ? Promise.resolve()
            : (real.markPendingClear?.(key) ?? Promise.resolve()),
      }),
      clearAll: () => tracked(real.clearAll()),
      ...(real.remove && {
        remove: (...args: Parameters<NonNullable<typeof real.remove>>) => {
          world.removed.push(args[0]);
          const delayMs = world.faults.removeDelayMs;
          return tracked(
            (world.faults.holdRemoves
              ? new Promise<void>((resolve) => heldRemoves.push(resolve))
              : delayMs > 0
                ? new Promise((resolve) => setTimeout(resolve, delayMs))
                : Promise.resolve()
            ).then(() => {
              if (world.faults.failRemoves || world.faults.refusing.has(args[0]))
                throw new Error("The disk refused the removal.");
              return real.remove?.(...args);
            }),
          );
        },
      }),
    };
    const core = startCore(dataDir, {
      log,
      agents: await agentsAdapter(dataDir),
      ownAi: runner,
      conversationFiles: true,
      conversationFilesStore: store,
    });
    core.on("consent.requested", (request) => {
      const serviceId = request.flow.service.id;
      const pairingId = serviceId.startsWith("agent:") ? serviceId.slice("agent:".length) : "";
      void core.respondToConsent(request.requestId, !declined.has(pairingId));
    });
    core.on("agents.noteTurn", (event) => events.push(event));
    await core.setAgentsEnabled(true);
    return core;
  };
  world.core = await launch();
  return world;
}

export async function connectProgram(
  world: World,
  client: "claude-code" | "codex",
  folderIds: string[] = [ALL_SHARED_ID],
): Promise<string> {
  const { pairing } = await world.core.connectAgent({
    name: `Program ${client}`,
    client,
    folderIds,
    propose: true,
  });
  return pairing.id;
}

/** Asks in a Note; a program that can't read it is refused, as the window shows it. */
export async function askOrRefused(
  world: World,
  input: Parameters<Core["askInNote"]>[0],
): Promise<NoteRequestStart | { kind: "refused" }> {
  try {
    return await world.core.askInNote(input);
  } catch (error) {
    if (error instanceof NotFoundError && error.wording?.key.startsWith("error.agent.")) {
      return { kind: "refused" };
    }
    throw error;
  }
}

/** Resolves with the request's last event once it landed, failed or stopped. */
export function turnEnd(
  world: World,
  start: NoteRequestStart | { kind: "refused" },
  timeoutMs = 20_000,
) {
  if (start.kind !== "started" && start.kind !== "sent") return Promise.resolve(null);
  const { turnId } = start;
  const ended = (each: NoteTurnEvent) =>
    each.turnId === turnId &&
    (each.state === "landed" || each.state === "failed" || each.state === "stopped");
  const found = world.events.find(ended);
  if (found) return Promise.resolve(found);
  return new Promise<NoteTurnEvent>((resolve, reject) => {
    const timer = setTimeout(() => {
      off();
      reject(new Error(`Request ${turnId} did not end in ${timeoutMs} ms`));
    }, timeoutMs);
    const off = world.core.on("agents.noteTurn", (event) => {
      if (!ended(event)) return;
      clearTimeout(timer);
      off();
      resolve(event);
    });
  });
}
