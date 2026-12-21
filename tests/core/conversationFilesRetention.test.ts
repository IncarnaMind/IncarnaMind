/**
 * End-to-end and store-level tests for Part 3 of `#4392`:
 * - B: 1-hour idle eviction (startup + periodic sweep), 2 GiB LRU total bound, active/queued/
 *   sent-meanwhile/Check protection, just-laid-out sparing, identical relayout paths, failed sweep
 *   retry with zero Activity, and switch-off clean no-op / leftover sweep.
 * - C8–C13: Six safety and lifecycle fixes from `#4396`'s second review.
 */

import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { Core } from "../../src/core";
import type { Logger, OwnAiRunner } from "../../src/core/adapters";
import {
  CONVERSATION_FILES_IDLE_MS,
  type ConversationFilesAdapter,
  type ConversationFilesBounds,
} from "../../src/core/agents/conversationFilesAdapter";
import {
  CONVERSATION_INDEX_FILE,
  CONVERSATION_INDEX_REL,
  CONVERSATION_LIBRARY_DIR,
  CONVERSATION_LIBRARY_FALLBACK_DIR,
} from "../../src/core/agents/conversationFilesFormat";
import { ALL_SHARED_ID, type NoteRequestStart, type NoteTurnEvent } from "../../src/core/api";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { MANIFEST_FILE } from "../../src/main/conversationFilesIo";
import { createConversationFilesState } from "../../src/main/conversationFilesState";
import { setMindScope } from "../../src/shared/mindScope";
import { agentsAdapter } from "../helpers/agents";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, writeMind } from "../helpers/minds";

type RunRequest = Parameters<OwnAiRunner["run"]>[0];
type RunEnd = Awaited<ReturnType<OwnAiRunner["run"]>>;

const isRoot = () => typeof process.getuid === "function" && process.getuid() === 0;

function makeGate() {
  let open: () => void = () => undefined;
  const shut = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { shut, open };
}

function makeCapturingLogger() {
  const warnings: { event: string; fields?: Record<string, unknown> }[] = [];
  const log: Logger = {
    info: () => undefined,
    warn: (event, fields) => {
      warnings.push({ event, fields: fields as Record<string, unknown> | undefined });
    },
    error: () => undefined,
  };
  return { log, warnings };
}

async function waitTurnEnded(
  core: Core,
  start: NoteRequestStart,
  events: NoteTurnEvent[],
): Promise<NoteTurnEvent> {
  expect(start.kind === "started" || start.kind === "sent").toBe(true);
  if (start.kind !== "started" && start.kind !== "sent") {
    throw new Error(`Expected started/sent, got ${start.kind}`);
  }
  const { turnId } = start;
  const done = () =>
    events.find(
      (each) =>
        each.turnId === turnId &&
        (each.state === "landed" || each.state === "failed" || each.state === "stopped"),
    );
  const existing = done();
  if (existing) return existing;
  return new Promise<NoteTurnEvent>((resolve, reject) => {
    const timer = setTimeout(() => {
      off();
      reject(new Error(`Turn ${turnId} did not end in time`));
    }, 20_000);
    const off = core.on("agents.noteTurn", (event) => {
      if (
        event.turnId === turnId &&
        (event.state === "landed" || event.state === "failed" || event.state === "stopped")
      ) {
        clearTimeout(timer);
        off();
        resolve(event);
      }
    });
  });
}

async function addDocToFolder(core: Core, filePath: string, folderId: string) {
  const [doc] = await addAndProcess(core, [filePath]);
  if (!doc) throw new Error(`Failed to process ${filePath}`);
  await core.assignDocumentGroup(doc.id, folderId);
  return doc;
}

async function launchCoreEnv(options: {
  dataDir?: string;
  conversationsDir?: string;
  stateFile?: string;
  conversationFiles: boolean;
  nowMs?: () => number;
  bounds?: ConversationFilesBounds;
  log?: Logger;
  folderOf?: (key: string) => Promise<string | null> | string | null;
  conversationsRoot?: () => Promise<string | null> | string | null;
  storeOverride?: (base: ConversationFilesAdapter) => ConversationFilesAdapter;
  onRun?: (request: RunRequest, folder: string) => Promise<RunEnd>;
}) {
  const conversationsDir = options.conversationsDir ?? (await createTempDataFolder());
  const stateFile =
    options.stateFile ?? join(await createTempDataFolder(), "conversation-files-dirs.json");
  const defaultFolderFor = async (key: string) => {
    const dir = join(conversationsDir, key);
    await mkdir(dir, { recursive: true });
    return dir;
  };
  const folderFor = options.folderOf ?? defaultFolderFor;
  const runner: OwnAiRunner = {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    choosesModes: () => false,
    folder: async (key) => (await folderFor(key)) ?? "",
    purge: async () => true,
    async run(request) {
      const dir = request.conversation
        ? ((await folderFor(request.conversation.key)) ?? conversationsDir)
        : conversationsDir;
      if (options.onRun) return options.onRun(request, dir);
      return { kind: "finished", reply: "OK." };
    },
  };
  const baseStore = createConversationFilesStore({
    folderOf: folderFor,
    conversationsRoot: options.conversationsRoot ?? (() => conversationsDir),
    stateFile,
    ...(options.bounds && { bounds: options.bounds }),
    ...(options.log && { log: options.log }),
  });
  const overridden = options.storeOverride ? options.storeOverride(baseStore) : baseStore;
  let sweepsStarted = 0;
  let sweepsFinished = 0;
  const sweepWaiters: Array<{ target: number; resolve: () => void }> = [];
  const waitForSweepTarget = (target: number): Promise<void> =>
    sweepsFinished >= target
      ? Promise.resolve()
      : new Promise<void>((resolve) => {
          sweepWaiters.push({ target, resolve });
        });
  const origEvict = overridden.evict?.bind(overridden);
  const store: ConversationFilesAdapter = origEvict
    ? {
        ...overridden,
        async evict(evictOptions) {
          const seq = ++sweepsStarted;
          try {
            return await origEvict(evictOptions);
          } finally {
            sweepsFinished = seq;
            for (let i = sweepWaiters.length - 1; i >= 0; i -= 1) {
              const waiter = sweepWaiters[i];
              if (waiter && sweepsFinished >= waiter.target) {
                sweepWaiters.splice(i, 1);
                waiter.resolve();
              }
            }
          }
        },
      }
    : overridden;
  const startupSweep = origEvict ? waitForSweepTarget(1) : Promise.resolve();
  const waitForFreshSweep = (): Promise<void> =>
    origEvict ? waitForSweepTarget(sweepsStarted + 1) : Promise.resolve();
  const dataDir = options.dataDir ?? (await createTempDataFolder());
  const core = startCore(dataDir, {
    agents: await agentsAdapter(dataDir),
    ownAi: runner,
    ...(options.conversationFiles && { conversationFiles: true }),
    conversationFilesStore: store,
    ...(options.nowMs && { now: () => new Date(options.nowMs?.() ?? Date.now()) }),
    ...(options.log && { log: options.log }),
  });
  core.on("consent.requested", (req) => void core.respondToConsent(req.requestId, true));
  await core.setAgentsEnabled(true);
  const existing = (await core.getAgents()).pairings[0];
  const pairing =
    existing ??
    (
      await core.connectAgent({
        name: "Retention Agent",
        client: "claude-code",
        folderIds: [ALL_SHARED_ID],
        propose: true,
      })
    ).pairing;
  const events: NoteTurnEvent[] = [];
  core.on("agents.noteTurn", (e) => events.push(e));
  return {
    core,
    dataDir,
    pairing,
    events,
    conversationsDir,
    stateFile,
    store,
    folderFor,
    startupSweep,
    waitForFreshSweep,
  };
}

describe("conversationFiles retention (B) & safety fixes (C8–C13) (#4392)", () => {
  it("sweeps idle conversations after 1 hour, spares running/sent-meanwhile/Check runs, retries failures with zero Activity, and relays out identical paths (B.1, B.3, B.4, B.5)", async () => {
    let nowMs = Date.UTC(2026, 6, 1, 10, 0, 0);
    const { log, warnings } = makeCapturingLogger();
    const runningGate = makeGate();
    const checkGate = makeGate();
    const runningEntered = makeGate();
    const checkEntered = makeGate();

    const env = await launchCoreEnv({
      conversationFiles: true,
      nowMs: () => nowMs,
      bounds: { idleMs: CONVERSATION_FILES_IDLE_MS, sweepMs: 35 },
      log,
      onRun: async (request) => {
        if (request.prompt.includes("HOLD_RUNNING")) {
          runningEntered.open();
          await runningGate.shut;
          return { kind: "finished", reply: "Running finished." };
        }
        if (request.prompt.includes("HOLD_CHECK")) {
          checkEntered.open();
          await checkGate.shut;
          return { kind: "finished", reply: "Check finished." };
        }
        return { kind: "finished", reply: "Done." };
      },
    });

    try {
      const folder = await env.core.createLibraryGroup({ name: "Harbour", description: "" });
      const src = await createSourceFolder();
      await addDocToFolder(
        env.core,
        await writeSourceFile(src, "Berth.md", "Berth 4 shore power cost £2.4 million."),
        folder.id,
      );

      // Create all 4 Notes up front so relayout sees the exact same Library and produces an identical INDEX.txt.
      const m1 = await env.core.createMind({ title: "Note 1", folderId: folder.id });
      const m2 = await env.core.createMind({ title: "Note 2", folderId: folder.id });
      const m3 = await env.core.createMind({ title: "Note 3", folderId: folder.id });
      const m4 = await env.core.createMind({ title: "Note 4", folderId: folder.id });
      const c4 = await connectToMind(env.core, m4.id);
      writeMind(c4, [note("Berth 4 shore power cost £2.4 million.")]);
      await c4.settled();
      c4.doc.destroy();

      // Conv 1: normal library/
      const s1 = await env.core.askInNote({
        mindId: m1.id,
        pairingId: env.pairing.id,
        words: "Lay out Conv 1.",
      });
      expect((await waitTurnEnded(env.core, s1, env.events)).state).toBe("landed");
      const conv1 = s1.kind === "started" ? s1.conversationId : "";
      const index1Before = await readFile(
        join(env.conversationsDir, conv1, CONVERSATION_INDEX_REL),
        "utf8",
      );

      // Conv 2: pre-existing User library/ -> uses incarnamind-library/
      const s2a = await env.core.askInNote({
        mindId: m2.id,
        pairingId: env.pairing.id,
        words: "Create Conv 2.",
      });
      expect((await waitTurnEnded(env.core, s2a, env.events)).state).toBe("landed");
      const conv2 = s2a.kind === "started" ? s2a.conversationId : "";
      await env.store.clear(conv2);
      const userLibDir = join(env.conversationsDir, conv2, CONVERSATION_LIBRARY_DIR);
      await mkdir(userLibDir, { recursive: true });
      await writeFile(join(userLibDir, "user-keep.txt"), "User owned.", "utf8");
      const s2 = await env.core.askInNote({
        mindId: m2.id,
        pairingId: env.pairing.id,
        conversationId: conv2,
        words: "Lay out Conv 2 fallback.",
      });
      expect((await waitTurnEnded(env.core, s2, env.events)).state).toBe("landed");
      const index2Before = await readFile(
        join(
          env.conversationsDir,
          conv2,
          CONVERSATION_LIBRARY_FALLBACK_DIR,
          CONVERSATION_INDEX_FILE,
        ),
        "utf8",
      );

      // Conv 3: active running request + sentMeanwhile follow-up
      const s3 = await env.core.askInNote({
        mindId: m3.id,
        pairingId: env.pairing.id,
        words: "HOLD_RUNNING",
      });
      const conv3 = s3.kind === "started" ? s3.conversationId : "";
      await runningEntered.shut;
      const s3Mean = await env.core.askInNote({
        mindId: m3.id,
        pairingId: env.pairing.id,
        conversationId: conv3,
        words: "Sent meanwhile follow-up.",
      });
      expect(s3Mean.kind).toBe("sent");

      // Conv 4: active Check running in conversation
      const s4 = await env.core.askInNote({
        mindId: m4.id,
        pairingId: env.pairing.id,
        words: "HOLD_CHECK",
        purpose: { kind: "check" },
      });
      const conv4 = s4.kind === "started" ? s4.conversationId : "";
      await checkEntered.shut;

      // Lock Conv 1 on disk (non-root) to exercise real failed sweep retry (B.4).
      const conv1Dir = join(env.conversationsDir, conv1);
      const lockedConv1 = !isRoot() && process.platform !== "win32";
      if (lockedConv1) await chmod(conv1Dir, 0o500);

      // Advance fake clock past 1 hour: next periodic sweep removes Conv 2, logs failure for locked Conv 1, spares Conv 3 & Conv 4.
      nowMs += CONVERSATION_FILES_IDLE_MS + 60_000;
      await env.waitForFreshSweep();
      expect(existsSync(join(env.conversationsDir, conv2, CONVERSATION_LIBRARY_FALLBACK_DIR))).toBe(
        false,
      );
      // User's own library/ in Conv 2 stays untouched.
      expect(await readFile(join(userLibDir, "user-keep.txt"), "utf8")).toBe("User owned.");
      // Conv 3 (running + sentMeanwhile) and Conv 4 (active Check) are SPARED!
      expect(existsSync(join(env.conversationsDir, conv3, CONVERSATION_LIBRARY_DIR))).toBe(true);
      expect(existsSync(join(env.conversationsDir, conv4, CONVERSATION_LIBRARY_DIR))).toBe(true);

      if (lockedConv1) {
        expect(warnings.some((w) => w.event === "agents.conversationFiles.evictFailed")).toBe(true);
        expect(existsSync(join(conv1Dir, CONVERSATION_LIBRARY_DIR))).toBe(true);
        // Unlock Conv 1 -> next periodic sweep removes it automatically!
        await chmod(conv1Dir, 0o700);
        await env.waitForFreshSweep();
        expect(existsSync(join(conv1Dir, CONVERSATION_LIBRARY_DIR))).toBe(false);
      } else {
        expect(existsSync(join(conv1Dir, CONVERSATION_LIBRARY_DIR))).toBe(false);
      }

      // B.4: ZERO Activity lines recorded for any sweep or sweep failure!
      const activity = await env.core.listAgentActivity(env.pairing.id);
      expect(activity.some((entry) => entry.problem === "files-clear-failed")).toBe(false);

      // Conversations and their stored replies remain intact in DB.
      expect((await env.core.noteConversation(conv1)).length).toBeGreaterThan(0);
      expect((await env.core.noteConversation(conv2)).length).toBeGreaterThan(0);

      // Release active runs.
      runningGate.open();
      checkGate.open();
      expect((await waitTurnEnded(env.core, s3, env.events)).state).toBe("landed");
      expect((await waitTurnEnded(env.core, s3Mean, env.events)).state).toBe("landed");
      const s4Ended = await waitTurnEnded(env.core, s4, env.events);
      expect(s4Ended.problem).toBe("no-marks");

      // B.5: Next request relays out under the exact same folder names and identical INDEX.txt!
      const s1Again = await env.core.askInNote({
        mindId: m1.id,
        pairingId: env.pairing.id,
        conversationId: conv1,
        words: "Relayout Conv 1.",
      });
      expect((await waitTurnEnded(env.core, s1Again, env.events)).state).toBe("landed");
      expect(
        await readFile(join(env.conversationsDir, conv1, CONVERSATION_INDEX_REL), "utf8"),
      ).toBe(index1Before);

      const s2Again = await env.core.askInNote({
        mindId: m2.id,
        pairingId: env.pairing.id,
        conversationId: conv2,
        words: "Relayout Conv 2.",
      });
      expect((await waitTurnEnded(env.core, s2Again, env.events)).state).toBe("landed");
      expect(
        await readFile(
          join(
            env.conversationsDir,
            conv2,
            CONVERSATION_LIBRARY_FALLBACK_DIR,
            CONVERSATION_INDEX_FILE,
          ),
          "utf8",
        ),
      ).toBe(index2Before);
    } finally {
      runningGate.open();
      checkGate.open();
      await env.core.close();
    }
  });

  it("sweeps idle files on app start after long close (both switch on and switch off) and is a zero-file no-op when clean (B.1, B.7)", async () => {
    let nowMs = Date.UTC(2026, 6, 1, 10, 0, 0);
    const dataDir = await createTempDataFolder();
    const conversationsDir = await createTempDataFolder();
    const stateFile = join(dataDir, "conversation-files-dirs.json");

    // Launch 1 (switch ON): lay out Conv A, then close app.
    const launch1 = await launchCoreEnv({
      dataDir,
      conversationsDir,
      stateFile,
      conversationFiles: true,
      nowMs: () => nowMs,
    });
    let convA = "";
    try {
      const folder = await launch1.core.createLibraryGroup({ name: "Docs", description: "" });
      const src = await createSourceFolder();
      await addDocToFolder(
        launch1.core,
        await writeSourceFile(src, "Report.md", "Startup sweep content."),
        folder.id,
      );
      const mind = await launch1.core.createMind({ title: "Startup Note", folderId: folder.id });
      const s = await launch1.core.askInNote({
        mindId: mind.id,
        pairingId: launch1.pairing.id,
        words: "Lay out Conv A.",
      });
      expect((await waitTurnEnded(launch1.core, s, launch1.events)).state).toBe("landed");
      convA = s.kind === "started" ? s.conversationId : "";
      expect(existsSync(join(conversationsDir, convA, CONVERSATION_LIBRARY_DIR))).toBe(true);
    } finally {
      await launch1.core.close();
    }

    // Launch 2 (switch ON) after 2 hours closed -> startup sweep removes Conv A!
    nowMs += 2 * CONVERSATION_FILES_IDLE_MS;
    const launch2 = await launchCoreEnv({
      dataDir,
      conversationsDir,
      stateFile,
      conversationFiles: true,
      nowMs: () => nowMs,
    });
    let convB = "";
    try {
      await launch2.startupSweep;
      expect(existsSync(join(conversationsDir, convA, CONVERSATION_LIBRARY_DIR))).toBe(false);
      // Lay out Conv B before closing.
      const mindB = (await launch2.core.listMinds())[0];
      expect(mindB).toBeDefined();
      const s = await launch2.core.askInNote({
        mindId: mindB?.id ?? "",
        pairingId: launch2.pairing.id,
        words: "Lay out Conv B.",
      });
      expect((await waitTurnEnded(launch2.core, s, launch2.events)).state).toBe("landed");
      convB = s.kind === "started" ? s.conversationId : "";
      expect(existsSync(join(conversationsDir, convB, CONVERSATION_LIBRARY_DIR))).toBe(true);
    } finally {
      await launch2.core.close();
    }

    // Launch 3 (switch OFF!) after 2 more hours -> startup sweep STILL removes Conv B leftovers!
    nowMs += 2 * CONVERSATION_FILES_IDLE_MS;
    const launch3 = await launchCoreEnv({
      dataDir,
      conversationsDir,
      stateFile,
      conversationFiles: false,
      nowMs: () => nowMs,
    });
    try {
      await launch3.startupSweep;
      expect(existsSync(join(conversationsDir, convB, CONVERSATION_LIBRARY_DIR))).toBe(false);
    } finally {
      await launch3.core.close();
    }

    // Launch 4 (switch OFF on a fresh clean data dir) -> no-op, never creates state file!
    const cleanDataDir = await createTempDataFolder();
    const cleanStateFile = join(cleanDataDir, "conversation-files-dirs.json");
    const launch4 = await launchCoreEnv({
      dataDir: cleanDataDir,
      stateFile: cleanStateFile,
      conversationFiles: false,
      nowMs: () => nowMs,
    });
    try {
      await launch4.startupSweep;
      expect(existsSync(cleanStateFile)).toBe(false);
    } finally {
      await launch4.core.close();
    }
  });

  it("enforces the total byte LRU bound after each layout, removing least-recently-used first and sparing the just-laid-out conversation even when alone over the bound (B.2, B.3)", async () => {
    let nowMs = Date.UTC(2026, 6, 1, 12, 0, 0);
    // Each conversation's mirrored files (Doc ~4 KB + INDEX ~200 B) ≈ 4.3 KB; bound of 9,500 B fits 2 conversations, not 3.
    const env = await launchCoreEnv({
      conversationFiles: true,
      nowMs: () => nowMs,
      bounds: { maxTotalBytes: 9_500 },
    });

    try {
      const folder = await env.core.createLibraryGroup({ name: "Bound", description: "" });
      const src = await createSourceFolder();
      await addDocToFolder(
        env.core,
        await writeSourceFile(src, "Sized.md", "A".repeat(4_000)),
        folder.id,
      );

      const m1 = await env.core.createMind({ title: "Bound 1", folderId: folder.id });
      const m2 = await env.core.createMind({ title: "Bound 2", folderId: folder.id });
      const m3 = await env.core.createMind({ title: "Bound 3", folderId: folder.id });

      // T0: Conv 1 laid out (~4.3 KB)
      const s1 = await env.core.askInNote({
        mindId: m1.id,
        pairingId: env.pairing.id,
        words: "c1",
      });
      expect((await waitTurnEnded(env.core, s1, env.events)).state).toBe("landed");
      const conv1 = s1.kind === "started" ? s1.conversationId : "";

      // T0 + 10s: Conv 2 laid out (total ~8.6 KB <= 9.5 KB)
      nowMs += 10_000;
      const s2 = await env.core.askInNote({
        mindId: m2.id,
        pairingId: env.pairing.id,
        words: "c2",
      });
      expect((await waitTurnEnded(env.core, s2, env.events)).state).toBe("landed");
      const conv2 = s2.kind === "started" ? s2.conversationId : "";

      // T0 + 20s: refresh Conv 1 so Conv 2 becomes least-recently-used!
      nowMs += 10_000;
      const s1Touch = await env.core.askInNote({
        mindId: m1.id,
        pairingId: env.pairing.id,
        conversationId: conv1,
        words: "c1 refresh",
      });
      expect((await waitTurnEnded(env.core, s1Touch, env.events)).state).toBe("landed");

      // T0 + 30s: Conv 3 laid out (total ~12.9 KB > 9.5 KB) -> Conv 2 (LRU!) is evicted, Conv 1 & Conv 3 stay!
      nowMs += 10_000;
      const s3 = await env.core.askInNote({
        mindId: m3.id,
        pairingId: env.pairing.id,
        words: "c3",
      });
      expect((await waitTurnEnded(env.core, s3, env.events)).state).toBe("landed");
      const conv3 = s3.kind === "started" ? s3.conversationId : "";

      expect(existsSync(join(env.conversationsDir, conv2, CONVERSATION_LIBRARY_DIR))).toBe(false);
      expect(existsSync(join(env.conversationsDir, conv1, CONVERSATION_LIBRARY_DIR))).toBe(true);
      expect(existsSync(join(env.conversationsDir, conv3, CONVERSATION_LIBRARY_DIR))).toBe(true);
    } finally {
      await env.core.close();
    }

    // Single conversation alone exceeding maxTotalBytes is NEVER evicted when just laid out.
    const tightEnv = await launchCoreEnv({
      conversationFiles: true,
      nowMs: () => nowMs,
      bounds: { maxTotalBytes: 100 },
    });
    try {
      const folder = await tightEnv.core.createLibraryGroup({ name: "Huge", description: "" });
      const src = await createSourceFolder();
      await addDocToFolder(
        tightEnv.core,
        await writeSourceFile(src, "Big.md", "B".repeat(5_000)),
        folder.id,
      );
      const m1 = await tightEnv.core.createMind({ title: "Sole 1", folderId: folder.id });
      const m2 = await tightEnv.core.createMind({ title: "Sole 2", folderId: folder.id });

      const s1 = await tightEnv.core.askInNote({
        mindId: m1.id,
        pairingId: tightEnv.pairing.id,
        words: "sole 1",
      });
      expect((await waitTurnEnded(tightEnv.core, s1, tightEnv.events)).state).toBe("landed");
      const conv1 = s1.kind === "started" ? s1.conversationId : "";
      expect(existsSync(join(tightEnv.conversationsDir, conv1, CONVERSATION_LIBRARY_DIR))).toBe(
        true,
      );

      nowMs += 10_000;
      const s2 = await tightEnv.core.askInNote({
        mindId: m2.id,
        pairingId: tightEnv.pairing.id,
        words: "sole 2",
      });
      expect((await waitTurnEnded(tightEnv.core, s2, tightEnv.events)).state).toBe("landed");
      const conv2 = s2.kind === "started" ? s2.conversationId : "";
      // Older conv1 evicted; just-laid-out conv2 spared even though 5 KB >> 100 B!
      expect(existsSync(join(tightEnv.conversationsDir, conv1, CONVERSATION_LIBRARY_DIR))).toBe(
        false,
      );
      expect(existsSync(join(tightEnv.conversationsDir, conv2, CONVERSATION_LIBRARY_DIR))).toBe(
        true,
      );
    } finally {
      await tightEnv.core.close();
    }
  });

  it("guards root-null sync against tampered state records, cleans orphaned owned folders without taking User's library/, replaces corrupt state on clearAll, and clears real folders when records are tampered (C8, C9, C10, C11)", async () => {
    // C8: root is null (omitted), state record edited to name a User folder holding library/, then sync runs.
    const c8Root = await createTempDataFolder();
    const realConv = join(c8Root, "real-conv");
    const victimUserDir = join(c8Root, "user-folder");
    await mkdir(join(victimUserDir, CONVERSATION_LIBRARY_DIR), { recursive: true });
    await writeFile(join(victimUserDir, CONVERSATION_LIBRARY_DIR, "user.txt"), "Keep me!", "utf8");
    const c8State = join(c8Root, "state.json");
    await writeFile(
      c8State,
      JSON.stringify({
        version: 1,
        conversations: {
          "conv-c8": { folder: victimUserDir, libraryDir: CONVERSATION_LIBRARY_DIR, fileCount: 1 },
        },
      }),
      "utf8",
    );
    const c8Logger = makeCapturingLogger();
    const c8Store = createConversationFilesStore({
      folderOf: () => realConv,
      stateFile: c8State,
      log: c8Logger.log,
    });
    await c8Store.sync(
      "conv-c8",
      [{ relPath: "Docs/A.txt", contentKey: "k1", readContent: () => "Hello" }],
      "IncarnaMind Library index\nFiles below are read-only copies of the Documents and other Notes in reach. Editing them does not change the Library.\n",
    );
    expect(await readFile(join(victimUserDir, CONVERSATION_LIBRARY_DIR, "user.txt"), "utf8")).toBe(
      "Keep me!",
    );
    expect(
      c8Logger.warnings.some(
        (w) =>
          w.event === "agents.conversationFiles.skipUnsafeFolder" &&
          w.fields?.reason === "outside-expected",
      ),
    ).toBe(true);

    // C9 + C10: corrupt state + junk manifest -> sync claims incarnamind-library/ -> clearAll removes BOTH
    // incarnamind-library/ AND orphaned library/, replaces corrupt state with clean valid JSON, and NEVER takes User's library/!
    const c9Root = await createTempDataFolder();
    const convsRoot = join(c9Root, "convs");
    const convOrphan = join(convsRoot, "conv-orphan");
    const convUserOwned = join(convsRoot, "conv-user");
    await mkdir(convOrphan, { recursive: true });
    await mkdir(join(convUserOwned, CONVERSATION_LIBRARY_DIR), { recursive: true });
    await writeFile(
      join(convUserOwned, CONVERSATION_LIBRARY_DIR, "mine.txt"),
      "User's own notes.",
      "utf8",
    );
    await writeFile(join(convUserOwned, MANIFEST_FILE), "{not valid json", "utf8");

    const c9State = join(c9Root, "state.json");
    const c9Logger = makeCapturingLogger();
    const validIndexHeader =
      "IncarnaMind Library index\nFiles below are read-only copies of the Documents and other Notes in reach. Editing them does not change the Library.\n\nDocuments (1):\n- library/Docs/Secret.txt | Secret | pdf | Folder: Docs | 10 B\n";
    const c9Store1 = createConversationFilesStore({
      folderOf: (k) => join(convsRoot, k),
      conversationsRoot: () => convsRoot,
      stateFile: c9State,
      log: c9Logger.log,
    });
    await c9Store1.sync(
      "conv-orphan",
      [{ relPath: "Docs/Secret.txt", contentKey: "k1", readContent: () => "OLD SECRET TEXT" }],
      validIndexHeader,
    );
    expect(existsSync(join(convOrphan, CONVERSATION_LIBRARY_DIR, "Docs", "Secret.txt"))).toBe(true);

    // Corrupt both state file and in-folder manifest, then run sync on a fresh store -> claims incarnamind-library/.
    await writeFile(c9State, "{{corrupt state", "utf8");
    await writeFile(join(convOrphan, MANIFEST_FILE), "{{corrupt manifest", "utf8");
    const c9Store2 = createConversationFilesStore({
      folderOf: (k) => join(convsRoot, k),
      conversationsRoot: () => convsRoot,
      stateFile: c9State,
      log: c9Logger.log,
    });
    const res2 = await c9Store2.sync(
      "conv-orphan",
      [{ relPath: "Docs/New.txt", contentKey: "k2", readContent: () => "NEW TEXT" }],
      validIndexHeader,
    );
    expect(res2?.libraryDir).toBe(CONVERSATION_LIBRARY_FALLBACK_DIR);
    expect(existsSync(join(convOrphan, CONVERSATION_LIBRARY_DIR, "Docs", "Secret.txt"))).toBe(true);

    // clearAll removes incarnamind-library/ (owned by valid manifest/record) while keeping unowned library/
    // (no record and no valid manifest) and User's conv-user/library/mine.txt intact, logging ambiguousOrphan once!
    await c9Store2.clearAll();
    expect(existsSync(join(convOrphan, CONVERSATION_LIBRARY_FALLBACK_DIR))).toBe(false);
    expect(existsSync(join(convOrphan, CONVERSATION_LIBRARY_DIR))).toBe(true);
    expect(existsSync(join(convOrphan, MANIFEST_FILE))).toBe(false);
    expect(await readFile(join(convUserOwned, CONVERSATION_LIBRARY_DIR, "mine.txt"), "utf8")).toBe(
      "User's own notes.",
    );
    expect(
      c9Logger.warnings.some((w) => w.event === "agents.conversationFiles.ambiguousOrphan"),
    ).toBe(true);

    // C10: Corrupt state file alone -> clean clearAll replaces it with valid empty JSON so next launch logs zero corruptState!
    const c10State = join(c9Root, "c10-state.json");
    await writeFile(c10State, "not-json-at-all", "utf8");
    const c10EmptyRoot = join(c9Root, "empty-convs");
    await mkdir(c10EmptyRoot, { recursive: true });
    const c10Log1 = makeCapturingLogger();
    const c10Store1 = createConversationFilesStore({
      folderOf: () => null,
      conversationsRoot: () => c10EmptyRoot,
      stateFile: c10State,
      log: c10Log1.log,
    });
    await c10Store1.clearAll();
    expect(c10Log1.warnings.some((w) => w.event === "agents.conversationFiles.corruptState")).toBe(
      true,
    );
    expect(JSON.parse(await readFile(c10State, "utf8"))).toEqual({ version: 1, conversations: {} });

    const c10Log2 = makeCapturingLogger();
    const c10Store2 = createConversationFilesStore({
      folderOf: () => null,
      conversationsRoot: () => c10EmptyRoot,
      stateFile: c10State,
      log: c10Log2.log,
    });
    await c10Store2.clearAll();
    expect(c10Log2.warnings.some((w) => w.event === "agents.conversationFiles.corruptState")).toBe(
      false,
    );

    // C11: Tampered record pointing outside root -> clear(key) skips outside victim AND still clears real conversation's library/!
    const c11Root = await createTempDataFolder();
    const c11Convs = join(c11Root, "convs");
    const c11RealConv = join(c11Convs, "conv-real");
    const c11Victim = join(c11Root, "outside-victim");
    await mkdir(join(c11Victim, CONVERSATION_LIBRARY_DIR), { recursive: true });
    await writeFile(join(c11Victim, CONVERSATION_LIBRARY_DIR, "safe.txt"), "Do not delete", "utf8");
    const c11State = join(c11Root, "state.json");
    const c11Store1 = createConversationFilesStore({
      folderOf: () => c11RealConv,
      conversationsRoot: () => c11Convs,
      stateFile: c11State,
    });
    await c11Store1.sync(
      "conv-real",
      [{ relPath: "Docs/Real.txt", contentKey: "r1", readContent: () => "Real copy" }],
      validIndexHeader,
    );
    expect(existsSync(join(c11RealConv, CONVERSATION_LIBRARY_DIR, "Docs", "Real.txt"))).toBe(true);
    // Tamper state record to point to outside victim.
    await writeFile(
      c11State,
      JSON.stringify({
        version: 1,
        conversations: {
          "conv-real": { folder: c11Victim, libraryDir: CONVERSATION_LIBRARY_DIR, fileCount: 1 },
        },
      }),
      "utf8",
    );
    const c11Store2 = createConversationFilesStore({
      folderOf: () => c11RealConv,
      conversationsRoot: () => c11Convs,
      stateFile: c11State,
    });
    await expect(c11Store2.clear("conv-real")).rejects.toThrow();
    expect(await readFile(join(c11Victim, CONVERSATION_LIBRARY_DIR, "safe.txt"), "utf8")).toBe(
      "Do not delete",
    );
    expect(existsSync(join(c11RealConv, CONVERSATION_LIBRARY_DIR))).toBe(false);
    expect(await readFile(c11State, "utf8")).toContain("conv-real");
  });

  it("retries failed conversation/Note deletes on the very next sweep before 1 hour (C12) and reports switch-off delete clear failures only when real leftovers fail (C13)", async () => {
    let nowMs = Date.UTC(2026, 6, 1, 15, 0, 0);
    const dataDir = await createTempDataFolder();
    const conversationsDir = await createTempDataFolder();
    const stateFile = join(dataDir, "conversation-files-dirs.json");

    // Launch 1 (switch ON): lay out 3 conversations (one for deleteNoteConversation, one for deleteMind, one for deletePermanently).
    const launch1 = await launchCoreEnv({
      dataDir,
      conversationsDir,
      stateFile,
      conversationFiles: true,
      nowMs: () => nowMs,
    });
    let convDel = "";
    let convMind = "";
    let convCleanMindId = "";
    let mindFailId = "";
    try {
      const folder = await launch1.core.createLibraryGroup({ name: "Del", description: "" });
      const src = await createSourceFolder();
      await addDocToFolder(
        launch1.core,
        await writeSourceFile(src, "Info.md", "Delete retry content."),
        folder.id,
      );

      const m1 = await launch1.core.createMind({ title: "Conv Del Note", folderId: folder.id });
      const s1 = await launch1.core.askInNote({
        mindId: m1.id,
        pairingId: launch1.pairing.id,
        words: "Lay out 1.",
      });
      expect((await waitTurnEnded(launch1.core, s1, launch1.events)).state).toBe("landed");
      convDel = s1.kind === "started" ? s1.conversationId : "";

      const m2 = await launch1.core.createMind({ title: "Mind Del Note", folderId: folder.id });
      mindFailId = m2.id;
      const s2 = await launch1.core.askInNote({
        mindId: m2.id,
        pairingId: launch1.pairing.id,
        words: "Lay out 2.",
      });
      expect((await waitTurnEnded(launch1.core, s2, launch1.events)).state).toBe("landed");
      convMind = s2.kind === "started" ? s2.conversationId : "";

      // A third Note with NO mirrored files (cleared already) to prove C13 clean case records zero Activity.
      const m3 = await launch1.core.createMind({ title: "Clean Note", folderId: folder.id });
      convCleanMindId = m3.id;
    } finally {
      await launch1.core.close();
    }

    // Launch 2:
    // 1) Delete Clean Note (no leftovers) -> ZERO files-clear-failed Activity!
    // 2) After startup reach sync settles, lock convDel and convMind (on non-root POSIX) ->
    //    deleteNoteConversation and deleteMind both succeed without throwing, record
    //    files-clear-failed (tool: null), and mark pendingClear: true!
    // 3) Unlock -> next sweep just 1 second later (well before 1 hour!) removes BOTH leftovers!
    const syncedAtStart = new Set<string>();
    const startupSynced = makeGate();
    const launch2 = await launchCoreEnv({
      dataDir,
      conversationsDir,
      stateFile,
      conversationFiles: false,
      nowMs: () => nowMs,
      bounds: { idleMs: CONVERSATION_FILES_IDLE_MS, sweepMs: 60_000 },
      storeOverride: (base) => ({
        ...base,
        async sync(key, ...rest) {
          try {
            return await base.sync(key, ...rest);
          } finally {
            syncedAtStart.add(key);
            if (syncedAtStart.has(convDel) && syncedAtStart.has(convMind)) {
              startupSynced.open();
            }
          }
        },
      }),
    });
    const convDelDir = join(conversationsDir, convDel);
    const convMindDir = join(conversationsDir, convMind);
    const canChmod = !isRoot() && process.platform !== "win32";
    try {
      await Promise.all([launch2.startupSweep, startupSynced.shut]);
      // C13 clean case: deleting a Note with no leftovers records ZERO files-clear-failed Activity.
      await launch2.core.deleteMind(convCleanMindId);
      const cleanActivity = await launch2.core.listAgentActivity(launch2.pairing.id);
      expect(cleanActivity.some((e) => e.problem === "files-clear-failed")).toBe(false);

      if (canChmod) {
        await chmod(convDelDir, 0o500);
        await chmod(convMindDir, 0o500);

        // C13 + C12: permanent delete of conversation whose leftover fails to remove
        await launch2.core.deleteNoteConversation(convDel);
        // C13 + C12: deleting Note whose leftover fails to remove
        await launch2.core.deleteMind(mindFailId);

        const failActivity = (await launch2.core.listAgentActivity(launch2.pairing.id)).filter(
          (e) => e.problem === "files-clear-failed" && e.tool === null,
        );
        expect(failActivity.length).toBeGreaterThanOrEqual(2);
        // State file marked both pendingClear: true
        const savedState = JSON.parse(await readFile(stateFile, "utf8")) as {
          conversations: Record<string, { pendingClear?: boolean }>;
        };
        expect(savedState.conversations[convDel]?.pendingClear).toBe(true);
        expect(savedState.conversations[convMind]?.pendingClear).toBe(true);

        // Unlock both -> sweep just 1 second later (BEFORE 1 hour!) removes BOTH!
        await chmod(convDelDir, 0o700);
        await chmod(convMindDir, 0o700);
        nowMs += 1_000;
        const retried = await launch2.store.evict?.({
          nowMs,
          idleMs: CONVERSATION_FILES_IDLE_MS,
        });
        expect(retried).toBe(2);
        expect(existsSync(join(convDelDir, CONVERSATION_LIBRARY_DIR))).toBe(false);
        expect(existsSync(join(convMindDir, CONVERSATION_LIBRARY_DIR))).toBe(false);
      }
    } finally {
      if (canChmod) {
        await chmod(convDelDir, 0o700).catch(() => undefined);
        await chmod(convMindDir, 0o700).catch(() => undefined);
      }
      await launch2.core.close();
    }
  });

  it("keeps the running turn's mirrored files unchanged when saved Search scope changes while a follow-up waits (C15)", async () => {
    let runCount = 0;
    const run1Entered = makeGate();
    const run1Release = makeGate();
    const followUpAtResolve = makeGate();
    const followUpResolveRelease = makeGate();
    let gateNextResolve = false;
    let syncCount = 0;
    const steeredInRun1: string[] = [];
    const indexSeenByRun: string[] = [];

    const env = await launchCoreEnv({
      conversationFiles: true,
      bounds: { idleMs: CONVERSATION_FILES_IDLE_MS, sweepMs: 60_000 },
      storeOverride: (base) => ({
        ...base,
        async resolveTarget(key) {
          if (gateNextResolve) {
            gateNextResolve = false;
            followUpAtResolve.open();
            await followUpResolveRelease.shut;
          }
          return base.resolveTarget ? base.resolveTarget(key) : null;
        },
        async sync(key, items, renderIndex, dir, nowMs) {
          syncCount += 1;
          return base.sync(key, items, renderIndex, dir, nowMs);
        },
      }),
      onRun: async (request, folder) => {
        runCount += 1;
        const myRun = runCount;
        indexSeenByRun.push(await readFile(join(folder, CONVERSATION_INDEX_REL), "utf8"));
        if (myRun === 1) {
          request.own?.meanwhile?.((_id, prompt) => {
            steeredInRun1.push(typeof prompt === "function" ? prompt() : prompt);
          });
          run1Entered.open();
          await run1Release.shut;
        }
        return { kind: "finished", reply: `Run ${myRun} finished.` };
      },
    });

    try {
      const folderA = await env.core.createLibraryGroup({ name: "ScopeA", description: "" });
      const folderB = await env.core.createLibraryGroup({ name: "ScopeB", description: "" });
      const src = await createSourceFolder();
      const [docA] = await addAndProcess(env.core, [
        await writeSourceFile(src, "Alpha.md", "Alpha content under ScopeA."),
      ]);
      const [docB] = await addAndProcess(env.core, [
        await writeSourceFile(src, "Beta.md", "Beta content under ScopeB."),
      ]);
      if (!docA || !docB) throw new Error("Expected indexed docs");
      await env.core.assignDocumentGroup(docA.id, folderA.id);
      await env.core.assignDocumentGroup(docB.id, folderB.id);

      const mind = await env.core.createMind({
        title: "C15 Scope Race Note",
        folderId: folderA.id,
      });
      const client = await connectToMind(env.core, mind.id);
      setMindScope(client.doc, { folderIds: [folderA.id], documentIds: [], tagIds: [] });
      await client.settled();

      // Turn 1 starts with saved scope A and holds inside the runner.
      const s1 = await env.core.askInNote({
        mindId: mind.id,
        pairingId: env.pairing.id,
        words: "Start run 1 under saved scope A.",
      });
      expect(s1.kind).toBe("started");
      if (s1.kind !== "started") throw new Error("Expected started");
      const convId = s1.conversationId;
      await run1Entered.shut;
      const convDir = join(env.conversationsDir, convId);
      const indexBeforeFollowUp = await readFile(join(convDir, CONVERSATION_INDEX_REL), "utf8");
      expect(indexBeforeFollowUp).toContain("Alpha");
      expect(indexBeforeFollowUp).not.toContain("Beta");
      const syncsAfterRun1Start = syncCount;

      // Pause the follow-up's beforeSend inside resolveTarget, then change saved scope from A -> B while it waits.
      gateNextResolve = true;
      const s2 = await env.core.askInNote({
        mindId: mind.id,
        pairingId: env.pairing.id,
        conversationId: convId,
        words: "Follow-up sent without explicit scope.",
      });
      expect(s2.kind).toBe("sent");
      if (s2.kind === "sent") env.core.sendNowInNote(convId, s2.turnId);
      await followUpAtResolve.shut;

      setMindScope(client.doc, { folderIds: [folderB.id], documentIds: [], tagIds: [] });
      await client.settled();
      client.doc.destroy();

      // Release resolveTarget -> beforeSend must see scope changed, abort without syncing B, and defer follow-up!
      followUpResolveRelease.open();
      await new Promise((r) => setTimeout(r, 80));

      expect(steeredInRun1).toEqual([]);
      expect(syncCount).toBe(syncsAfterRun1Start);
      expect(await readFile(join(convDir, CONVERSATION_INDEX_REL), "utf8")).toBe(
        indexBeforeFollowUp,
      );
      expect(existsSync(join(convDir, CONVERSATION_LIBRARY_DIR, "ScopeA", "Alpha.txt"))).toBe(true);
      expect(existsSync(join(convDir, CONVERSATION_LIBRARY_DIR, "ScopeB", "Beta.txt"))).toBe(false);

      // End Run 1 -> deferred follow-up starts Run 2 and ONLY NOW lays out Scope B!
      run1Release.open();
      expect((await waitTurnEnded(env.core, s1, env.events)).state).toBe("landed");
      expect((await waitTurnEnded(env.core, s2, env.events)).state).toBe("landed");
      expect(runCount).toBe(2);
      expect(indexSeenByRun[0]).toContain("Alpha");
      expect(indexSeenByRun[0]).not.toContain("Beta");
      expect(indexSeenByRun[1]).toContain("Beta");
      expect(indexSeenByRun[1]).not.toContain("Alpha");
    } finally {
      followUpResolveRelease.open();
      run1Release.open();
      await env.core.close();
    }
  });

  it("retries failed revoke-consent clears on a later consent change and on the idle sweep while consent stays off (C16)", async () => {
    const runRecoveryCase = async (mode: "consent-change" | "sweep") => {
      let clearAttempts = 0;
      let syncCalls = 0;
      let failClear = true;
      const env = await launchCoreEnv({
        conversationFiles: true,
        bounds: {
          idleMs: CONVERSATION_FILES_IDLE_MS,
          sweepMs: mode === "sweep" ? 35 : 60_000,
        },
        storeOverride: (base) => ({
          ...base,
          async sync(key, items, renderIndex, dir, nowMs) {
            syncCalls += 1;
            return base.sync(key, items, renderIndex, dir, nowMs);
          },
          async clear(key) {
            clearAttempts += 1;
            if (failClear) throw new Error("Simulated EACCES on revoke clear");
            return base.clear(key);
          },
          async evict(opts) {
            if (failClear) return 0;
            return base.evict ? base.evict(opts) : 0;
          },
        }),
      });
      try {
        const folder = await env.core.createLibraryGroup({ name: `C16-${mode}`, description: "" });
        const src = await createSourceFolder();
        const [doc] = await addAndProcess(env.core, [
          await writeSourceFile(src, "Memo.md", "Confidential memo."),
        ]);
        if (!doc) throw new Error("Expected indexed doc");
        await env.core.assignDocumentGroup(doc.id, folder.id);
        const mind = await env.core.createMind({ title: `Note ${mode}`, folderId: folder.id });
        const s1 = await env.core.askInNote({
          mindId: mind.id,
          pairingId: env.pairing.id,
          words: "Lay out files before revoke.",
        });
        expect((await waitTurnEnded(env.core, s1, env.events)).state).toBe("landed");
        const convId = s1.kind === "started" ? s1.conversationId : "";
        const libDir = join(env.conversationsDir, convId, CONVERSATION_LIBRARY_DIR);
        expect(existsSync(libDir)).toBe(true);
        expect(syncCalls).toBe(1);

        // Revoke consent while clear fails both attempts -> files stay on disk, Activity recorded.
        await env.core.revokeConsent("hosted-agents", `agent:${env.pairing.id}`);
        await vi.waitFor(
          () => {
            expect(clearAttempts).toBeGreaterThanOrEqual(2);
          },
          { timeout: 10_000 },
        );
        await vi.waitFor(
          async () => {
            const activity = await env.core.listAgentActivity(env.pairing.id);
            expect(activity.some((e) => e.problem === "files-clear-failed")).toBe(true);
          },
          { timeout: 10_000 },
        );
        expect(existsSync(libDir)).toBe(true);

        // Filesystem recovers while consent stays OFF.
        failClear = false;
        if (mode === "consent-change") {
          const other = (
            await env.core.connectAgent({
              name: "Other Agent",
              client: "codex",
              folderIds: [ALL_SHARED_ID],
              propose: true,
            })
          ).pairing;
          await env.core.allowDataFlow("hosted-agents", `agent:${other.id}`);
          await vi.waitFor(
            () => {
              expect(existsSync(libDir)).toBe(false);
            },
            { timeout: 10_000 },
          );
        } else {
          await env.waitForFreshSweep();
          await vi.waitFor(
            () => {
              expect(existsSync(libDir)).toBe(false);
            },
            { timeout: 10_000 },
          );
        }
        // Consent is still off and nothing was laid out again!
        const flows = await env.core.listDataFlows();
        const entry = flows.find(
          (each) =>
            each.flow.id === "hosted-agents" && each.flow.service.id === `agent:${env.pairing.id}`,
        );
        expect(entry?.consent).not.toBe("accepted");
        expect(syncCalls).toBe(1);
      } finally {
        await env.core.close();
      }
    };

    await runRecoveryCase("consent-change");
    await runRecoveryCase("sweep");
  });

  it("keeps failed state saves pending across set, delete, and clear so retries persist to disk (C17)", async () => {
    if (process.platform === "win32" || isRoot()) return;
    const stateParent = await createTempDataFolder();
    const stateDir = join(stateParent, "sub");
    await mkdir(stateDir, { recursive: true });
    const stateFile = join(stateDir, "conversation-files-dirs.json");
    const state = createConversationFilesState(stateFile);
    const entry1 = {
      folder: join(stateDir, "c1"),
      libraryDir: CONVERSATION_LIBRARY_DIR,
      fileCount: 1,
      totalBytes: 128,
      lastUsedAt: 1000,
    };
    const entry2 = {
      folder: join(stateDir, "c2"),
      libraryDir: CONVERSATION_LIBRARY_DIR,
      fileCount: 2,
      totalBytes: 256,
      lastUsedAt: 2000,
    };

    await state.set("c1", entry1);
    const savedBefore = JSON.parse(await readFile(stateFile, "utf8")) as {
      conversations: Record<string, unknown>;
    };
    expect(Object.keys(savedBefore.conversations)).toEqual(["c1"]);

    // Remove traverse permission on stateParent so save() fails once with EACCES while the real stateFile stays intact.
    const failNextSaveOnce = async (fn: () => Promise<void>) => {
      await chmod(stateParent, 0o000);
      try {
        await expect(fn()).rejects.toThrow();
      } finally {
        await chmod(stateParent, 0o700);
      }
    };

    // 1. Failed delete leaves in-memory and disk state untouched so retry removes both together.
    await failNextSaveOnce(() => state.delete("c1"));
    expect(await state.get("c1")).toEqual(entry1);
    expect(await readFile(stateFile, "utf8")).toContain("c1");
    await state.delete("c1");
    expect(await state.get("c1")).toBeNull();
    const afterDelete = JSON.parse(await readFile(stateFile, "utf8")) as {
      conversations: Record<string, unknown>;
    };
    expect(Object.keys(afterDelete.conversations)).toEqual([]);

    // 2. Failed set leaves state untouched -> retry writes the record to disk.
    await failNextSaveOnce(() => state.set("c2", entry2));
    expect(await state.get("c2")).toBeNull();
    await state.set("c2", entry2);
    const afterSet = JSON.parse(await readFile(stateFile, "utf8")) as {
      conversations: Record<string, unknown>;
    };
    expect(Object.keys(afterSet.conversations)).toEqual(["c2"]);

    // 3. Failed clear leaves in-memory and disk state untouched so retry clears both together.
    await failNextSaveOnce(() => state.clear());
    expect(await state.all()).toHaveLength(1);
    await state.clear();
    expect(await state.all()).toHaveLength(0);
    const afterClear = JSON.parse(await readFile(stateFile, "utf8")) as {
      conversations: Record<string, unknown>;
    };
    expect(Object.keys(afterClear.conversations)).toEqual([]);

    // 4. End-to-end store.clear: if state save fails once, mirrored files stay intact until retry persists removal first.
    const convsRoot = await createTempDataFolder();
    const convFolder = join(convsRoot, "conv-retry");
    await mkdir(convFolder, { recursive: true });
    const store = createConversationFilesStore({
      folderOf: () => convFolder,
      conversationsRoot: () => convsRoot,
      stateFile,
    });
    await store.sync(
      "conv-retry",
      [{ relPath: "A.txt", contentKey: "k1", readContent: () => "Alpha" }],
      "Index\n",
    );
    await failNextSaveOnce(() => store.clear("conv-retry"));
    // Neither mirrored files nor disk record were removed when state save failed.
    expect(existsSync(join(convFolder, CONVERSATION_LIBRARY_DIR))).toBe(true);
    expect(await readFile(stateFile, "utf8")).toContain("conv-retry");
    await store.clear("conv-retry");
    expect(existsSync(join(convFolder, CONVERSATION_LIBRARY_DIR))).toBe(false);
    expect(await readFile(stateFile, "utf8")).not.toContain("conv-retry");
  });

  it("clears via readable in-folder manifest when state file returns EACCES, reports no failure when nothing is left, and never guesses without a record (C18)", async () => {
    if (process.platform === "win32" || isRoot()) return;
    const convsRoot = await createTempDataFolder();
    const stateDir = await createTempDataFolder();
    const stateFile = join(stateDir, "conversation-files-dirs.json");
    const convFolder = join(convsRoot, "conv-eacces");
    const userOnlyFolder = join(convsRoot, "conv-user-only");
    await mkdir(convFolder, { recursive: true });
    await mkdir(join(userOnlyFolder, CONVERSATION_LIBRARY_DIR), { recursive: true });
    await writeFile(
      join(userOnlyFolder, CONVERSATION_LIBRARY_DIR, "user-note.txt"),
      "User's own folder.",
      "utf8",
    );

    const store1 = createConversationFilesStore({
      folderOf: (key) => (key === "conv-eacces" ? convFolder : userOnlyFolder),
      conversationsRoot: () => convsRoot,
      stateFile,
    });
    await store1.sync(
      "conv-eacces",
      [{ relPath: "Doc.txt", contentKey: "k1", readContent: () => "Synced doc." }],
      "Index\n",
    );
    expect(existsSync(join(convFolder, CONVERSATION_LIBRARY_DIR, "Doc.txt"))).toBe(true);
    expect(existsSync(join(convFolder, MANIFEST_FILE))).toBe(true);

    // Lock the app-data state file (EACCES) and clear through a fresh store instance.
    await chmod(stateFile, 0o000);
    try {
      const store2 = createConversationFilesStore({
        folderOf: (key) => (key === "conv-eacces" ? convFolder : userOnlyFolder),
        conversationsRoot: () => convsRoot,
        stateFile,
      });
      // Readable in-folder manifest establishes ownership -> folder & manifest removed; nothing is
      // left, so the state error is only logged, never told to the User as a failed clear (#4392).
      await expect(store2.clear("conv-eacces")).resolves.toBeUndefined();
      expect(existsSync(join(convFolder, CONVERSATION_LIBRARY_DIR))).toBe(false);
      expect(existsSync(join(convFolder, MANIFEST_FILE))).toBe(false);

      // Neither state (EACCES) nor manifest (absent) establishes ownership -> User's own library/ is NEVER touched!
      await expect(store2.clear("conv-user-only")).rejects.toThrow();
      expect(
        await readFile(join(userOnlyFolder, CONVERSATION_LIBRARY_DIR, "user-note.txt"), "utf8"),
      ).toBe("User's own folder.");

      // Once state file becomes readable again, retry succeeds and removes the stale app-data record.
      await chmod(stateFile, 0o600);
      await store2.clear("conv-eacces");
      expect(await readFile(stateFile, "utf8")).not.toContain("conv-eacces");
    } finally {
      await chmod(stateFile, 0o600).catch(() => undefined);
    }
  });

  it("refuses to sweep a record pointing outside any root when both root and folder are unknown (switch off and on)", async () => {
    const nowMs = Date.UTC(2026, 6, 1, 14, 0, 0);
    for (const conversationFiles of [false, true]) {
      const victimDir = await createTempDataFolder();
      const victimLib = join(victimDir, CONVERSATION_LIBRARY_DIR);
      await mkdir(victimLib, { recursive: true });
      await writeFile(join(victimLib, "keep.txt"), "Must stay untouched.", "utf8");

      const dataDir = await createTempDataFolder();
      const stateFile = join(dataDir, "conversation-files-dirs.json");
      await writeFile(
        stateFile,
        JSON.stringify({
          version: 1,
          conversations: {
            "conv-outside": {
              folder: victimDir,
              libraryDir: CONVERSATION_LIBRARY_DIR,
              fileCount: 1,
              totalBytes: 20,
              lastUsedAt: nowMs - 2 * CONVERSATION_FILES_IDLE_MS,
            },
          },
        }),
        "utf8",
      );

      const { log, warnings } = makeCapturingLogger();
      const env = await launchCoreEnv({
        dataDir,
        stateFile,
        conversationFiles,
        nowMs: () => nowMs,
        bounds: { idleMs: CONVERSATION_FILES_IDLE_MS, sweepMs: 60_000 },
        log,
        folderOf: () => null,
        conversationsRoot: () => null,
      });
      try {
        await env.startupSweep;
        // Nothing removed from the outside folder.
        expect(await readFile(join(victimLib, "keep.txt"), "utf8")).toBe("Must stay untouched.");
        // State record kept intact.
        const saved = JSON.parse(await readFile(stateFile, "utf8")) as {
          conversations: Record<string, { folder: string; libraryDir: string }>;
        };
        expect(saved.conversations["conv-outside"]?.folder).toBe(victimDir);
        // Exactly one warning in the log, and zero Activity lines.
        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toEqual({
          event: "agents.conversationFiles.skipUnsafeFolder",
          fields: { reason: "unknown-root-and-folder" },
        });
        const activity = await env.core.listAgentActivity(env.pairing.id);
        expect(activity.some((entry) => entry.problem === "files-clear-failed")).toBe(false);

        // Even when both idle and byte bounds match in one evict call, still refuses with one warning.
        warnings.length = 0;
        const removed = await env.store.evict?.({
          nowMs,
          idleMs: CONVERSATION_FILES_IDLE_MS,
          maxTotalBytes: 1,
        });
        expect(removed).toBe(0);
        expect(warnings).toHaveLength(1);
        expect(await readFile(join(victimLib, "keep.txt"), "utf8")).toBe("Must stay untouched.");
      } finally {
        await env.core.close();
      }
    }
  });
});
