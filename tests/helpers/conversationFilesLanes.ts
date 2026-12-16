import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { CONVERSATION_INDEX_REL } from "../../src/core/agents/conversationFilesFormat";
import { ALL_SHARED_ID } from "../../src/core/api";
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

type Hold = "layout" | "clear" | "touch" | "recorded";

export type LaneStep =
  | { readonly kind: "type" | "send" | "sendWhileTyping" | "deleteConversation"; readonly note: number }
  | { readonly kind: "deleteNote"; readonly note: number }
  | { readonly kind: "hold"; readonly at: Hold }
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
  run(step: LaneStep): Promise<void>;
  /** Releases every hold and waits for every step to end. */
  settle(): Promise<void>;
  /** Folders that hold laid-out text no conversation may have now. */
  leftovers(): Promise<string[]>;
  close(): Promise<void>;
  /** For fixed sequences: waits until a hold is reached. */
  reached(at: Hold): Promise<void>;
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
  const holding = new Map<Hold, number>();
  const arrived = new Map<Hold, () => void>();
  let gate = Promise.withResolvers<void>();

  const hold = (at: Hold) => holding.set(at, (holding.get(at) ?? 0) + 1);
  const holdAt = async (at: Hold): Promise<void> => {
    const left = holding.get(at) ?? 0;
    if (left === 0) return;
    holding.set(at, left - 1);
    arrived.get(at)?.();
    arrived.delete(at);
    await gate.promise;
  };

  const wire = () => {
    hooks.beforeSync = async (key) => {
      allowed.syncedIn.set(key, allowed.seq);
      await holdAt("layout");
    };
    hooks.beforeClear = () => holdAt("clear");
    hooks.beforeTouch = () => holdAt("touch");
    hooks.beforeRecorded = () => holdAt("recorded");
    hooks.onRun = (request) => {
      const rel = request.conversationFiles ? readsLibrary(request.instructions) : null;
      const key = request.conversation?.key;
      if (!rel || !key) return;
      world.sendsChecked += 1;
      if (!existsSync(join(env.conversationsDir, key, rel))) {
        violations.push(`a Send in ${key} was told to read ${rel}, which was not on disk`);
      }
    };
  };

  const fire = (what: string, work: () => Promise<unknown>) => {
    const running = work().then(
      () => count(what),
      (error: unknown) => count(`${what} refused: ${error instanceof Error ? error.name : "?"}`),
    );
    pending.add(running);
    void running.finally(() => pending.delete(running));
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

  const settle = async () => {
    for (let round = 0; round < 50 && (pending.size > 0 || holding.size > 0); round += 1) {
      holding.clear();
      gate.resolve();
      gate = Promise.withResolvers<void>();
      await Promise.race([Promise.all([...pending]), sleep(60_000)]);
    }
    if (pending.size > 0) violations.push(`${pending.size} steps never ended`);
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
      const listing = holding.get("recorded") ?? 0;
      await settle();
      if (listing > 0) hold("recorded");
      await env.core.close();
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
    hold: (step) => {
      if ("at" in step) hold(step.at);
    },
    release: () => {
      holding.clear();
      gate.resolve();
      gate = Promise.withResolvers<void>();
    },
  };

  /** Its index lists every other Note: the one left out, apart from deleted ones, is its own. */
  const noteOf = async (folder: string): Promise<number | null> => {
    const index = await readFile(join(folder, CONVERSATION_INDEX_REL), "utf8").catch(() => "");
    const listed = new Set([...index.matchAll(/mindId: ([0-9a-f-]+)/g)].map((each) => each[1]));
    const missing = notes.flatMap((id, k) => (listed.has(id) ? [] : [k]));
    const live = missing.filter((k) => !allowed.deletedNotes.has(k));
    if (live.length === 1) return live[0] ?? null;
    return live.length === 0 ? (missing[0] ?? null) : null;
  };

  const world: LaneWorld = {
    violations,
    outcomes,
    conversationsDir: env.conversationsDir,
    sendsChecked: 0,
    async run(step) {
      allowed.seq += 1;
      await steps[step.kind](step);
    },
    settle,
    async leftovers() {
      const left: string[] = [];
      for (const id of await readdir(env.conversationsDir)) {
        const folder = join(env.conversationsDir, id);
        if (!existsSync(join(folder, CONVERSATION_INDEX_REL))) continue;
        const note = await noteOf(folder);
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
        if (why.length > 0) {
          const index = note === null ? await readFile(join(folder, CONVERSATION_INDEX_REL), "utf8") : "";
          left.push(`${id} (Note ${note}): ${why.join(", ")}${index && `\n${index.slice(0, 800)}`}`);
        }
      }
      return left;
    },
    async close() {
      await settle();
      await env.core.close();
    },
    reached(at) {
      hold(at);
      return new Promise<void>((resolve, reject) => {
        arrived.set(at, resolve);
        setTimeout(() => reject(new Error(`Nothing reached the ${at} hold`)), 15_000);
      });
    },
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

const WEIGHTS: readonly [number, (note: number, at: Hold) => LaneStep][] = [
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
  [6, () => ({ kind: "release" })],
];

/** `length` steps drawn from `seed`, with the waits between them. */
export function generate(seed: number, length: number): { step: LaneStep; waitTicks: number }[] {
  const random = seeded(seed);
  const total = WEIGHTS.reduce((sum, [weight]) => sum + weight, 0);
  const holds: Hold[] = ["layout", "clear", "touch"];
  const out: { step: LaneStep; waitTicks: number }[] = [];
  for (let i = 0; i < length; i += 1) {
    let pick = random() * total;
    const note = Math.floor(random() * NOTES);
    const at = holds[Math.floor(random() * holds.length)] ?? "layout";
    for (const [weight, make] of WEIGHTS) {
      pick -= weight;
      if (pick < 0) {
        out.push({ step: make(note, at), waitTicks: Math.floor(random() * 4) });
        break;
      }
    }
  }
  return out;
}
