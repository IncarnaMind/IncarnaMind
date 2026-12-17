import { existsSync, readFileSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { CONVERSATION_INDEX_REL } from "../../src/core/agents/conversationFilesFormat";
import { ALL_SHARED_ID } from "../../src/core/api";
import { MANIFEST_FILE } from "../../src/main/conversationFilesIo";
import {
  type ConversationFilesHooks,
  ended,
  startConversationFilesCore,
} from "./conversationFilesCore";
import { buildSyntheticLibrary } from "./conversationFilesScale";
import { createTempDataFolder } from "./core";

/** Notes in the world, each alone in its own Folder with one Document named after its number. */
export const NOTES = 10;
const HOUR = 60 * 60 * 1000;

type Hold = "layout" | "write" | "clear" | "touch" | "recorded" | "run";

export type LaneStep =
  | {
      readonly kind: "type" | "send" | "sendWhileTyping" | "deleteConversation";
      readonly note: number;
    }
  | { readonly kind: "deleteNote"; readonly note: number }
  | { readonly kind: "hold"; readonly at: Hold }
  | { readonly kind: "renameDocument"; readonly doc: number; readonly name: number }
  | { readonly kind: "moveDocument"; readonly doc: number; readonly folder: number }
  | { readonly kind: "deleteDocument"; readonly doc: number }
  | {
      readonly kind:
        | "typeAll"
        | "consentOff"
        | "consentOn"
        | "localOn"
        | "localOff"
        | "disconnect"
        | "reconnect"
        | "idle"
        | "restart"
        | "release";
    };

/** What the User did, as far as which conversation may still hold laid-out text. */
interface Allowed {
  localOnly: boolean;
  connected: boolean;
  consented: boolean;
  pairingId: string;
  /** The step count, and the step at which every conversation's files stopped being allowed. */
  seq: number;
  revokedAll: number;
  /** The last restart: a conversation only typed into before it may not keep its files. */
  restarted: number;
  revokedAt: Promise<string | null> | null;
  disconnecting: Promise<unknown> | null;
  readonly deletedNotes: Map<number, number>;
  readonly deletedConversations: Map<string, number>;
  readonly sentBy: Map<string, string>;
  readonly sentOf: Map<number, string[]>;
  readonly syncedIn: Map<string, number>;
}

export interface LaneWorld {
  readonly violations: string[];
  readonly outcomes: Map<string, number>;
  readonly conversationsDir: string;
  sendsChecked: number;
  /** Takes a step; with `wait`, until what it started has ended. */
  run(step: LaneStep, wait?: boolean): Promise<void>;
  /** Releases every hold and waits for every step to end. */
  settle(): Promise<void>;
  /** Folders that hold laid-out text no conversation may have now. */
  leftovers(): Promise<string[]>;
  /** Files under the conversations folder that name Document `doc` or hold its text, the manifest aside. */
  copiesOf(doc: number): Promise<string[]>;
  close(): Promise<void>;
  /** For fixed sequences: holds the next `at` step, of `note`'s conversation if given. */
  hold(at: Hold, note?: number): Promise<void>;
  release(at?: Hold): void;
  /** Starts waiting, up to `ms`, for one more layout of each of `notes` to be written. */
  laidOut(notes: readonly number[], ms?: number): Promise<void>;
  env(): Awaited<ReturnType<typeof startConversationFilesCore>>;
  noteId(note: number): string;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const readsLibrary = (instructions: string): string | null =>
  /read `([^`]*INDEX\.txt)` first/.exec(instructions)?.[1] ?? null;

/**
 * A world of `NOTES` Notes over the core with conversation files on, driven a step at a time.
 * Files idle for `idleMs` go at the next sweep, every `sweepMs`.
 */
export async function startLaneWorld(
  bounds: { idleMs: number; sweepMs: number } = { idleMs: HOUR, sweepMs: HOUR },
): Promise<LaneWorld> {
  const BOUNDS = bounds;
  const stateFile = join(await createTempDataFolder(), "conversation-files-dirs.json");
  const hooks: ConversationFilesHooks = {};
  let env = await startConversationFilesCore({ stateFile, bounds: BOUNDS, hooks });
  const library = await buildSyntheticLibrary(
    env.core,
    env.dataDir,
    await createTempDataFolder(),
    NOTES,
    NOTES,
  );
  const notes: string[] = [];
  for (let k = 0; k < NOTES; k += 1) {
    const mind = await env.core.createMind({ title: `Note ${k}`, folderId: library.folderIds[k] });
    notes.push(mind.id);
  }
  const allowed: Allowed = {
    localOnly: false,
    connected: true,
    consented: true,
    pairingId: env.pairing.id,
    seq: 0,
    revokedAll: -1,
    restarted: -1,
    revokedAt: null,
    disconnecting: null,
    deletedNotes: new Map(),
    deletedConversations: new Map(),
    sentBy: new Map(),
    sentOf: new Map(),
    syncedIn: new Map(),
  };
  const violations: string[] = [];
  const outcomes = new Map<string, number>();
  const count = (what: string) => outcomes.set(what, (outcomes.get(what) ?? 0) + 1);
  const pending = new Set<Promise<unknown>>();
  const holds: { at: Hold; note?: number; arrived: () => void }[] = [];
  const gates = new Map<Hold, PromiseWithResolvers<void>>();

  /** Its index lists every other Note: the one left out, apart from deleted ones, is its own. */
  const folderNames = new Map(
    (await env.core.getLibrary()).groups.map((group) => [group.id, group.name]),
  );
  const noteOfIndex = (index: string): number | null => {
    const listed = new Set([...index.matchAll(/mindId: ([0-9a-f-]+)/g)].map((each) => each[1]));
    const missing = notes.flatMap((id, k) => (listed.has(id) ? [] : [k]));
    const live = missing.filter((k) => !allowed.deletedNotes.has(k));
    if (live.length === 1) return live[0] ?? null;
    if (live.length === 0) return missing[0] ?? null;
    // A Note whose Folder holds Documents is scoped to that Folder, so its index lists no other
    // Note; the Scope line names the Folder, and each Note has its own (#4392).
    const scoped = index.match(/^(?:Scope: |当前范围：)[^“\n]*“([^”]+)”/m)?.[1];
    const k = library.folderIds.findIndex((id) => folderNames.get(id) === scoped);
    return k >= 0 && k < notes.length ? k : null;
  };
  const indexOf = (key: string): string => {
    try {
      return readFileSync(join(env.conversationsDir, key, CONVERSATION_INDEX_REL), "utf8");
    } catch {
      return "";
    }
  };

  const hold = (at: Hold, note?: number) =>
    new Promise<void>((arrived, missed) => {
      holds.push({ at, note, arrived });
      setTimeout(() => missed(new Error(`Nothing reached the ${at} hold`)), 15_000);
    });
  const holdAny = (at: Hold) => holds.push({ at, arrived: () => undefined });
  const noteOfKey = new Map<string, number | null>();
  const holdAt = async (at: Hold, key?: string): Promise<void> => {
    const note = key === undefined ? null : (noteOfKey.get(key) ?? noteOfIndex(indexOf(key)));
    const i = holds.findIndex(
      (each) => each.at === at && (each.note === undefined || each.note === note),
    );
    const entry = holds[i];
    if (!entry) return;
    holds.splice(i, 1);
    let gate = gates.get(at);
    if (!gate) {
      gate = Promise.withResolvers<void>();
      gates.set(at, gate);
    }
    entry.arrived();
    await gate.promise;
  };
  const release = (at?: Hold) => {
    for (const kind of at ? [at] : [...gates.keys()]) {
      gates.get(kind)?.resolve();
      gates.delete(kind);
    }
    for (let i = holds.length - 1; i >= 0; i -= 1) {
      if (!at || holds[i]?.at === at) holds.splice(i, 1);
    }
  };

  const libraryOf = (request: Parameters<NonNullable<ConversationFilesHooks["onRun"]>>[0]) => {
    const rel = request.conversationFiles ? readsLibrary(request.instructions) : null;
    const key = request.conversation?.key;
    return rel && key
      ? { key, rel, there: existsSync(join(env.conversationsDir, key, rel)) }
      : null;
  };

  const wire = () => {
    hooks.beforeSync = async (key, indexText) => {
      allowed.syncedIn.set(key, allowed.seq);
      noteOfKey.set(key, noteOfIndex(indexText));
      await holdAt("layout", key);
    };
    hooks.afterSync = (key, written) => {
      checkBindings(key, written);
      const note = noteOfKey.get(key);
      if (note !== undefined && note !== null) layoutsOf.set(note, (layoutsOf.get(note) ?? 0) + 1);
    };
    hooks.beforeWrite = (key) => holdAt("write", key);
    hooks.beforeClear = async (key) => {
      await holdAt("clear", key);
      bound.delete(key);
    };
    hooks.onEvicted = (key) => bound.delete(key);
    hooks.beforeTouch = (key) => holdAt("touch", key);
    hooks.beforeRecorded = () => holdAt("recorded");
    hooks.onRun = (request) => {
      const told = libraryOf(request);
      if (!told) return;
      world.sendsChecked += 1;
      if (!told.there) {
        violations.push(
          `a Send in ${told.key} was told to read ${told.rel}, which was not on disk`,
        );
      }
    };
    hooks.beforeRunEnds = async (request) => {
      await holdAt("run", request.conversation?.key);
      const told = libraryOf(request);
      if (told && !told.there) {
        violations.push(`${told.rel} went from ${told.key} while its program was reading it`);
      }
    };
  };

  let fired: Promise<void>[] = [];
  const fire = (what: string, work: () => Promise<unknown>): void => {
    const running = work().then(
      () => {
        count(what);
      },
      (error: unknown) => {
        count(`${what} refused: ${error instanceof Error ? error.name : "?"}`);
      },
    );
    pending.add(running);
    void running.finally(() => pending.delete(running));
    fired.push(running);
  };

  const send = async (note: number) => {
    const start = await env.core.askInNote({ mindId: notes[note] ?? "", words: "Go" });
    if (start.kind !== "started") return;
    allowed.sentBy.set(start.conversationId, allowed.pairingId);
    allowed.sentOf.set(note, [...(allowed.sentOf.get(note) ?? []), start.conversationId]);
    const end = await Promise.race([ended(env.core, start, env.events), sleep(60_000)]);
    if (!end) violations.push(`a Send in Note ${note} never ended`);
  };

  const type = (note: number) =>
    env.core.typedInNote({ mindId: notes[note] ?? "", pairingId: allowed.pairingId });

  /** A removal the reach watch started before a quit still writes once the core is closed. */
  const writesEnded = async () => {
    for (let waited = 0; (hooks.writing ?? 0) > 0 && waited < 30_000; waited += 20) {
      await sleep(20);
    }
  };

  const settle = async () => {
    for (let round = 0; round < 50 && pending.size > 0; round += 1) {
      release();
      await Promise.race([Promise.all([...pending]), sleep(60_000)]);
    }
    release();
    if (pending.size > 0) violations.push(`${pending.size} steps never ended`);
    // A request sent while a run went on lays out with no step waiting for it.
    for (let waited = 0; (hooks.writing ?? 0) > 0 && waited < 30_000; waited += 20) {
      release();
      await sleep(20);
    }
    if ((hooks.writing ?? 0) > 0) violations.push("a store write never ended");
    // A typed layout or a sweep may still be finishing behind the steps that started it.
    await sleep(Math.min(BOUNDS.sweepMs * 2, 200));
  };

  const steps: Record<LaneStep["kind"], (step: LaneStep) => void | Promise<void>> = {
    type: (step) => fire("type", () => type("note" in step ? step.note : 0)),
    typeAll: () => {
      for (let k = 0; k < NOTES; k += 1) fire("type", () => type(k));
    },
    send: (step) => fire("send", () => send("note" in step ? step.note : 0)),
    sendWhileTyping: (step) => {
      const note = "note" in step ? step.note : 0;
      fire("type", () => type(note));
      fire("send while typing", () => send(note));
    },
    deleteConversation: (step) => {
      const ids = allowed.sentOf.get("note" in step ? step.note : 0) ?? [];
      const id = ids[ids.length - 1];
      if (!id) return;
      allowed.deletedConversations.set(id, allowed.seq);
      fire("conversation deleted", () => env.core.deleteNoteConversation(id));
    },
    deleteNote: (step) => {
      const note = "note" in step ? step.note : 0;
      allowed.deletedNotes.set(note, allowed.seq);
      fire("Note deleted", () => env.core.deleteMind(notes[note] ?? ""));
    },
    consentOff: () => {
      if (!allowed.consented || !allowed.connected) return;
      allowed.consented = false;
      allowed.revokedAll = allowed.seq;
      const revoked = env.core.revokeConsent("hosted-agents", `agent:${allowed.pairingId}`);
      allowed.revokedAt = revoked;
      fire("consent taken back", () => revoked);
    },
    consentOn: () => {
      const revokedAt = allowed.revokedAt;
      if (!revokedAt || !allowed.connected) return;
      allowed.revokedAt = null;
      allowed.consented = true;
      const pairing = allowed.pairingId;
      fire("consent restored", async () => {
        const at = await revokedAt;
        if (at) await env.core.restoreConsent("hosted-agents", `agent:${pairing}`, at);
      });
    },
    localOn: () => {
      allowed.localOnly = true;
      allowed.revokedAll = allowed.seq;
      fire("Local mode on", () => env.core.setLocalOnly(true));
    },
    localOff: () => {
      allowed.localOnly = false;
      fire("Local mode off", () => env.core.setLocalOnly(false));
    },
    disconnect: () => {
      if (!allowed.connected) return;
      allowed.connected = false;
      allowed.revokedAll = allowed.seq;
      const pairing = allowed.pairingId;
      const done = env.core.disconnectAgent(pairing);
      allowed.disconnecting = done;
      fire("program disconnected", () => done);
    },
    reconnect: async () => {
      if (allowed.connected) return;
      // A held store write stands for one that never ends; the disconnect's clears wait behind it.
      release();
      await allowed.disconnecting?.catch(() => undefined);
      const { pairing } = await env.core.connectAgent({
        name: "Agent",
        client: "claude-code",
        folderIds: [ALL_SHARED_ID],
        propose: true,
      });
      Object.assign(allowed, {
        connected: true,
        consented: true,
        revokedAt: null,
        pairingId: pairing.id,
      });
      count("program connected");
    },
    idle: async () => {
      await sleep(Math.min(BOUNDS.idleMs + BOUNDS.sweepMs * 2, 1_000));
    },
    restart: async () => {
      const kept = [...holds];
      await settle();
      holds.push(...kept);
      await env.core.close();
      await writesEnded();
      env = await startConversationFilesCore({
        dataDir: env.dataDir,
        conversationsDir: env.conversationsDir,
        stateFile,
        bounds: BOUNDS,
        hooks,
      });
      const pairings = (await env.core.getAgents()).pairings;
      if (!pairings.some((each) => each.id === allowed.pairingId)) {
        Object.assign(allowed, { connected: true, consented: true, revokedAt: null });
      }
      allowed.pairingId = env.pairing.id;
      allowed.restarted = allowed.seq;
      count("restart");
    },
    renameDocument: (step) => {
      if (!("name" in step)) return;
      const id = library.documentIds[step.doc] ?? "";
      fire("Document renamed", () => env.core.renameDocument(id, `Shared ${step.name}`));
    },
    deleteDocument: (step) => {
      if (!("doc" in step)) return;
      const id = library.documentIds[step.doc] ?? "";
      fire("Document deleted", () => env.core.deleteDocument(id));
    },
    moveDocument: (step) => {
      if (!("folder" in step)) return;
      const id = library.documentIds[step.doc] ?? "";
      const folder = library.folderIds[step.folder] ?? null;
      fire("Document moved", () => env.core.assignDocumentGroup(id, folder));
    },
    hold: (step) => {
      if ("at" in step) holdAny(step.at);
    },
    release: () => release(),
  };

  /** Each conversation's saved paths since its files were last removed, and their Documents. */
  const bound = new Map<string, Map<string, string>>();
  const checkBindings = (
    key: string,
    written: Readonly<Record<string, { documentId: string }>>,
  ) => {
    for (const [path, documentId] of bound.get(key) ?? []) {
      const now = written[path]?.documentId;
      if (now === undefined) violations.push(`${key} lost the binding of ${path}`);
      else if (now !== documentId) violations.push(`${key} bound ${path} to another Document`);
    }
    bound.set(key, new Map(Object.entries(written).map(([path, each]) => [path, each.documentId])));
  };

  const layoutsOf = new Map<number, number>();
  const laidOut = async (of: readonly number[], ms = 15_000) => {
    const before = of.map((note) => layoutsOf.get(note) ?? 0);
    for (let waited = 0; waited < ms; waited += 20) {
      if (of.every((note, i) => (layoutsOf.get(note) ?? 0) > (before[i] ?? 0))) return;
      await sleep(20);
    }
  };

  const world: LaneWorld = {
    violations,
    outcomes,
    conversationsDir: env.conversationsDir,
    sendsChecked: 0,
    async run(step, wait = false) {
      allowed.seq += 1;
      fired = [];
      await steps[step.kind](step);
      if (wait) await Promise.all(fired);
    },
    settle,
    async copiesOf(doc) {
      const name = doc % 2 === 1 ? `报告-${doc}` : `Report-${doc}`;
      const text = doc % 2 === 1 ? `文档${doc}第1行` : `Document ${doc}, line 1:`;
      const found: string[] = [];
      if (!existsSync(env.conversationsDir)) return found;
      for (const rel of await readdir(env.conversationsDir, { recursive: true })) {
        if (basename(rel) === MANIFEST_FILE) continue;
        const path = join(env.conversationsDir, rel);
        if (!(await stat(path)).isFile()) continue;
        const content = await readFile(path, "utf8");
        if (rel.includes(name) || content.includes(name) || content.includes(text)) found.push(rel);
      }
      return found;
    },
    async leftovers() {
      const left: string[] = [];
      for (const id of await readdir(env.conversationsDir)) {
        const folder = join(env.conversationsDir, id);
        if (!existsSync(join(folder, CONVERSATION_INDEX_REL))) continue;
        const note = noteOfIndex(indexOf(id));
        const sentBy = allowed.sentBy.get(id);
        const written = allowed.syncedIn.get(id) ?? -1;
        const since = (step: number | undefined) => step !== undefined && written <= step;
        const why = [
          allowed.localOnly && "Local mode is on",
          !allowed.connected && "the program is disconnected",
          !allowed.consented && "consent is taken back",
          since(allowed.revokedAll) && "it was written before everything was cleared",
          note === null && "its Note can't be told",
          note !== null && allowed.deletedNotes.has(note) && "its Note is deleted",
          allowed.deletedConversations.has(id) && "the conversation is deleted",
          sentBy !== undefined && sentBy !== allowed.pairingId && "its program was disconnected",
          sentBy === undefined &&
            since(allowed.restarted) &&
            "it was only typed into before a restart",
        ].filter(Boolean);
        if (why.length > 0) left.push(`${id} (Note ${note}): ${why.join(", ")}`);
      }
      return left;
    },
    async close() {
      await settle();
      await env.core.close();
      await writesEnded();
    },
    hold,
    release,
    laidOut,
    env: () => env,
    noteId: (note) => notes[note] ?? "",
  };
  wire();
  return world;
}

/** A seeded pseudo-random source (mulberry32). */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const WEIGHTS: readonly [number, (note: number, at: Hold, other: number) => LaneStep][] = [
  [20, (note) => ({ kind: "type", note })],
  [3, () => ({ kind: "typeAll" })],
  [12, (note) => ({ kind: "send", note })],
  [8, (note) => ({ kind: "sendWhileTyping", note })],
  [4, (note) => ({ kind: "deleteConversation", note })],
  [1, (note) => ({ kind: "deleteNote", note })],
  [3, () => ({ kind: "consentOff" })],
  [3, () => ({ kind: "consentOn" })],
  [2, () => ({ kind: "localOn" })],
  [3, () => ({ kind: "localOff" })],
  [1, () => ({ kind: "disconnect" })],
  [2, () => ({ kind: "reconnect" })],
  [4, () => ({ kind: "idle" })],
  [1, () => ({ kind: "restart" })],
  [10, (_note, at) => ({ kind: "hold", at })],
  [4, (doc, _at, other) => ({ kind: "renameDocument", doc, name: other % 3 })],
  [3, (doc, _at, other) => ({ kind: "moveDocument", doc, folder: other })],
  [1, (doc) => ({ kind: "deleteDocument", doc })],
  [6, () => ({ kind: "release" })],
];

/** `length` steps drawn from `seed`, with the waits between them. */
export function generate(seed: number, length: number): { step: LaneStep; waitTicks: number }[] {
  const random = seeded(seed);
  const total = WEIGHTS.reduce((sum, [weight]) => sum + weight, 0);
  const holds: Hold[] = ["layout", "write", "clear", "touch"];
  const out: { step: LaneStep; waitTicks: number }[] = [];
  for (let i = 0; i < length; i += 1) {
    let pick = random() * total;
    const note = Math.floor(random() * NOTES);
    const at = holds[Math.floor(random() * holds.length)] ?? "layout";
    const other = Math.floor(random() * NOTES);
    for (const [weight, make] of WEIGHTS) {
      pick -= weight;
      if (pick < 0) {
        out.push({ step: make(note, at, other), waitTicks: Math.floor(random() * 4) });
        break;
      }
    }
  }
  return out;
}
