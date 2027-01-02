/**
 * Disconnecting a connected own-AI program must answer the User at once even when the old
 * program's output stays open on Windows for seconds after being told to stop (Seed 167), and
 * reconnecting the same program right after must work and never meet the old process.
 */
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import type { OwnAiRunner } from "../../src/core/adapters";
import type { NoteTurnEvent } from "../../src/core/api";
import { agentsAdapter, buildAgentShim } from "../helpers/agents";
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
});
