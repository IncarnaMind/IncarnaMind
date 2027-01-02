/**
 * Disconnecting a connected own-AI program must answer the User at once even when the old
 * program's output stays open on Windows for seconds after being told to stop (Seed 167), and
 * reconnecting the same program right after must work and never meet the old process.
 */
import { existsSync } from "node:fs";
import { mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import type { OwnAiRunner } from "../../src/core/adapters";
import type { ConversationFilesAdapter } from "../../src/core/agents/conversationFilesAdapter";
import { CONVERSATION_INDEX_REL } from "../../src/core/agents/conversationFilesFormat";
import { ALL_SHARED_ID, type NoteTurnEvent } from "../../src/core/api";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { agentsAdapter, buildAgentShim } from "../helpers/agents";
import { buildSyntheticLibrary } from "../helpers/conversationFilesScale";
import { createTempDataFolder, startCore } from "../helpers/core";

describe("fast Disconnect and immediate reconnect with a slow-draining process (Seed 167)", () => {
  // protects=disconnectAgent returns immediately after recording disconnection and telling the warm program to stop without waiting for leftover stdout to drain, and reconnecting the same program right after succeeds and gets a brand-new process/session rather than the old one; fails_when=disconnectAgent awaits a 5 s closeWarm drain or reconnecting reuses the old process
  test("returns immediately from disconnectAgent while warm output drains in background, and reconnecting straight after starts a fresh session", async () => {
    const dataDir = await createTempDataFolder();
    const home = await createTempDataFolder();
    const applications = await createTempDataFolder();
    const commands = await createTempDataFolder();
    const tempDir = await createTempDataFolder();
    const shim = await buildAgentShim();

    let nextProcessId = 1;
    let activeProcessId: number | null = null;
    const seenProcessIds: number[] = [];
    const seenLeaseKeys: string[] = [];
    const killedProcessIds: number[] = [];
    const slowDrainReleases: Array<() => void> = [];
    const slowDrainStarted = Promise.withResolvers<void>();
    let holdDrain = true;

    const runner: OwnAiRunner = {
      choosesModes: () => true,
      installed: async () => true,
      preflightFresh: async () => true,
      status: async () => ({ kind: "ready" }),
      hasWarm: () => activeProcessId !== null,
      run: async (request) => {
        if (activeProcessId === null) activeProcessId = nextProcessId++;
        seenProcessIds.push(activeProcessId);
        if (request.leaseKey) seenLeaseKeys.push(request.leaseKey);
        request.started?.();
        return { kind: "finished", reply: `Reply from process #${activeProcessId}` };
      },
      closeWarm: async () => {
        const old = activeProcessId;
        // Synchronously detach and tell the old process to stop, just like warmClaudePool.close().
        activeProcessId = null;
        if (old !== null) killedProcessIds.push(old);
        if (holdDrain) {
          slowDrainStarted.resolve();
          // Simulate a Windows grandchild holding stdout open for seconds after stop.
          await new Promise<void>((resolve) => {
            slowDrainReleases.push(resolve);
          });
        }
      },
      purge: async () => true,
    };

    const core = startCore(dataDir, {
      paths: { dataDir, home, documents: join(dataDir, "Documents"), tempDir },
      ownAi: runner,
      agents: {
        ...(await agentsAdapter(dataDir)),
        shimScript: shim,
        applications: [applications],
        commandFolders: async () => [commands],
        openLink: async () => undefined,
      },
    });
    const events: NoteTurnEvent[] = [];
    core.on("agents.noteTurn", (event) => events.push(event));

    try {
      const note = await core.createMind({ title: "Harbour Log" });
      const firstSettings = await core.setOwnAiProgram("claude-code", true);
      const first = firstSettings.pairings.find((p) => p.client === "claude-code");
      if (!first) throw new Error("Expected claude-code pairing");

      const ask1 = await core.askInNote({
        mindId: note.id,
        pairingId: first.id,
        words: "First question",
      });
      expect(ask1.kind).toBe("started");
      if (ask1.kind !== "started") throw new Error("Expected started");
      await expect
        .poll(() => events.find((e) => e.turnId === ask1.turnId && e.state === "landed"))
        .toBeTruthy();
      expect(seenProcessIds).toEqual([1]);

      // Disconnect while closeWarm's drain promise stays pending (simulating 5 s Windows drain).
      const started = performance.now();
      await core.disconnectAgent(first.id);
      const disconnectMs = performance.now() - started;

      // Must answer the User right away without waiting for releaseSlowDrain.
      expect(disconnectMs).toBeLessThan(1_000);
      await slowDrainStarted.promise;
      expect(killedProcessIds).toEqual([1]);

      // Reconnect the same program straight after while the old process's output is still draining.
      const secondSettings = await core.setOwnAiProgram("claude-code", true);
      const second = secondSettings.pairings.find((p) => p.client === "claude-code");
      if (!second) throw new Error("Expected reconnected claude-code pairing");
      expect(second.id).not.toBe(first.id);
      const ask2 = await core.askInNote({
        mindId: note.id,
        pairingId: second.id,
        words: "Second question",
      });
      expect(ask2.kind).toBe("started");
      if (ask2.kind !== "started") throw new Error("Expected started");
      await expect
        .poll(() => events.find((e) => e.turnId === ask2.turnId && e.state === "landed"))
        .toBeTruthy();

      // Reconnected session gets a fresh process and lease — never meeting process #1.
      expect(seenProcessIds).toEqual([1, 2]);
      expect(seenLeaseKeys[1]).not.toBe(seenLeaseKeys[0]);
    } finally {
      holdDrain = false;
      for (const release of slowDrainReleases) release();
      await core.close();
    }
  });

  // protects=when Disconnect returns while a slow-closing program still locks its conversation folders (as on Windows), both saved-row and typed-only conversations are marked pending clear so the next start's sweep removes their copied files once the program has closed; fails_when=clearOwnedByPairing skips markPendingClearMany or a locked folder's files remain on disk after the program exits and the next sweep runs
  test("sweeps copied files for both saved-row and typed-only conversations on next start after a slow-closing program unlocks them", async () => {
    const dataDir = await createTempDataFolder();
    const home = await createTempDataFolder();
    const applications = await createTempDataFolder();
    const commands = await createTempDataFolder();
    const tempDir = await createTempDataFolder();
    const conversationsDir = await createTempDataFolder();
    const stateFile = join(await createTempDataFolder(), "conversation-files-dirs.json");
    const shim = await buildAgentShim();

    const folderOf = async (key: string) => {
      const dir = join(conversationsDir, key);
      await mkdir(dir, { recursive: true });
      return dir;
    };
    const copiesRemaining = async () => {
      const names = await readdir(conversationsDir);
      const left: string[] = [];
      for (const name of names) {
        const dir = join(conversationsDir, name);
        if (existsSync(join(dir, CONVERSATION_INDEX_REL)) || (await readdir(dir)).length > 0) {
          left.push(name);
        }
      }
      return left;
    };

    let programAlive = false;
    let programClosed = false;
    const slowDrainStarted = Promise.withResolvers<void>();
    const slowDrainReleases: Array<() => void> = [];

    const baseStore = createConversationFilesStore({
      folderOf,
      conversationsRoot: () => conversationsDir,
      stateFile,
    });
    const lockingStore: ConversationFilesAdapter = {
      ...baseStore,
      clear: async (conversationKey) => {
        if (!programClosed) {
          throw Object.assign(
            new Error(`EBUSY: resource busy or locked, rmdir '${conversationKey}'`),
            { code: "EBUSY" },
          );
        }
        return baseStore.clear(conversationKey);
      },
    };

    const runner: OwnAiRunner = {
      choosesModes: () => true,
      installed: async () => true,
      preflightFresh: async () => true,
      status: async () => ({ kind: "ready" }),
      folder: folderOf,
      hasWarm: () => programAlive,
      run: async (request) => {
        programAlive = true;
        request.started?.();
        return { kind: "finished", reply: "Read." };
      },
      closeWarm: async () => {
        programAlive = false;
        if (!programClosed) {
          slowDrainStarted.resolve();
          await new Promise<void>((resolve) => {
            slowDrainReleases.push(resolve);
          });
          programClosed = true;
        }
      },
      purge: async () => true,
    };

    const agents = {
      ...(await agentsAdapter(dataDir)),
      shimScript: shim,
      applications: [applications],
      commandFolders: async () => [commands],
      openLink: async () => undefined,
    };

    const core = startCore(dataDir, {
      paths: { dataDir, home, documents: join(dataDir, "Documents"), tempDir },
      ownAi: runner,
      agents,
      conversationFilesStore: lockingStore,
    });
    const events: NoteTurnEvent[] = [];
    core.on("agents.noteTurn", (event) => events.push(event));

    try {
      await buildSyntheticLibrary(core, dataDir, await createTempDataFolder(), 4, 1);
      await core.setAgentsEnabled(true);
      const { pairing } = await core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [ALL_SHARED_ID],
        propose: true,
      });

      // 1. Conversation with saved rows.
      const savedNote = await core.createMind({ title: "Saved Conversation Note" });
      const ask = await core.askInNote({
        mindId: savedNote.id,
        pairingId: pairing.id,
        words: "Read the shared documents.",
      });
      expect(ask.kind).toBe("started");
      if (ask.kind !== "started") throw new Error("Expected started");
      await expect
        .poll(() => events.find((e) => e.turnId === ask.turnId && e.state === "landed"))
        .toBeTruthy();

      // 2. Typed-only conversation (no saved row in own_ai_conversations).
      const typedNote = await core.createMind({ title: "Typed Only Note" });
      await core.typedInNote({ mindId: typedNote.id, pairingId: pairing.id });
      expect(await core.latestNoteConversation(typedNote.id)).toBeNull();

      // Both conversations laid out copied files on disk.
      const beforeDisconnect = await copiesRemaining();
      expect(beforeDisconnect).toHaveLength(2);

      // Disconnect returns immediately while the program still locks both folders (EBUSY).
      const started = performance.now();
      await core.disconnectAgent(pairing.id);
      expect(performance.now() - started).toBeLessThan(1_000);
      await slowDrainStarted.promise;

      // Folders could not be deleted yet because the program had not finished closing.
      expect(await copiesRemaining()).toEqual(beforeDisconnect);

      // Now the slow-closing program finishes exiting and releases its folder locks.
      programClosed = true;
      for (const release of slowDrainReleases.splice(0)) release();
      await core.close();

      // Starting again runs the startup sweep, which removes every pending-clear folder's files.
      const nextStore = createConversationFilesStore({
        folderOf,
        conversationsRoot: () => conversationsDir,
        stateFile,
      });
      const restarted = startCore(dataDir, {
        paths: { dataDir, home, documents: join(dataDir, "Documents"), tempDir },
        ownAi: runner,
        agents,
        conversationFilesStore: nextStore,
      });
      try {
        await expect.poll(() => copiesRemaining(), { timeout: 10_000 }).toEqual([]);
      } finally {
        await restarted.close();
      }
    } finally {
      programClosed = true;
      for (const release of slowDrainReleases.splice(0)) release();
      await core.close().catch(() => undefined);
    }
  });
});
