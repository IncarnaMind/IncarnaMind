import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { Core } from "../../src/core";
import type { OwnAiRunner } from "../../src/core/adapters";
import type { ConversationFilesAdapter } from "../../src/core/agents/conversationFilesAdapter";
import { ALL_SHARED_ID, type NoteRequestStart, type NoteTurnEvent } from "../../src/core/api";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { buildAgentShim, startAgentsCore } from "./agents";
import { checkingModel } from "./checks";
import { blockedProbe } from "./conversationFilesScale";
import { createTempDataFolder } from "./core";

/**
 * A core with conversation files on, a connected program whose consent is given, and a store on
 * a temporary folder that counts its layouts and the Document texts they read; the program
 * records when a request reaches it.
 */
export async function startConversationFilesCore() {
  await buildAgentShim();
  // Not resolved: on Windows runners tmpdir() is the short 8.3 path the home guard allows.
  const conversationsDir = await createTempDataFolder();
  const folderOf = async (key: string) => {
    const dir = join(conversationsDir, key);
    await mkdir(dir, { recursive: true });
    return dir;
  };
  const probe = blockedProbe();
  const timing = { startedAt: 0, readyMs: 0, blockedMs: 0 };
  const counts = { reads: 0, syncs: 0, runs: 0 };
  /** Runs as each layout reaches the disk, before it writes: a test holds a layout here. */
  const hooks: { beforeSync?: () => Promise<void> } = {};
  const runner: OwnAiRunner = {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    choosesModes: () => true,
    folder: folderOf,
    purge: async () => true,
    async run(request) {
      counts.runs += 1;
      timing.readyMs = performance.now() - timing.startedAt;
      timing.blockedMs = probe.stopMs();
      request.started?.();
      return { kind: "finished", reply: "Ready." };
    },
  };
  const base = createConversationFilesStore({
    folderOf,
    conversationsRoot: () => conversationsDir,
  });
  const store: ConversationFilesAdapter = {
    ...base,
    async sync(key, items, renderIndex, dir, nowMs) {
      counts.syncs += 1;
      await hooks.beforeSync?.();
      const counted = items.map((item) => ({
        ...item,
        readContent: () => {
          counts.reads += 1;
          return item.readContent();
        },
      }));
      return base.sync(key, counted, renderIndex, dir, nowMs);
    },
  };
  const { core, dataDir } = await startAgentsCore(
    checkingModel({}),
    { ownAi: runner, conversationFiles: true, conversationFilesStore: store },
    { modelSetUp: false },
  );
  core.on("consent.requested", (request) => {
    void core.respondToConsent(request.requestId, true);
  });
  await core.setAgentsEnabled(true);
  const events: NoteTurnEvent[] = [];
  core.on("agents.noteTurn", (event) => events.push(event));
  const { pairing } = await core.connectAgent({
    name: "Agent",
    client: "claude-code",
    folderIds: [ALL_SHARED_ID],
    propose: true,
  });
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
