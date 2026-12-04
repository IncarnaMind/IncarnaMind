import { describe, expect, it, vi } from "vitest";
import type { OwnAiRunner } from "../../src/core/adapters";
import { createOwnAiConversations } from "../../src/core/agents/ownAiConversations";
import type { AgentPairing } from "../../src/core/api";
import { migrate, openDatabase } from "../../src/core/storage";

const PAIRING: AgentPairing = {
  id: "pairing-1",
  name: "Claude Code",
  folderIds: [],
  client: "claude-code",
  propose: true,
  lastUsedAt: null,
  createdAt: "2026-11-30T00:00:00.000Z",
};

function setupConversations(runner: OwnAiRunner) {
  const db = openDatabase(":memory:");
  migrate(db);
  let ids = 0;
  let seq = 0;
  const lifetime = new AbortController();
  const conversations = createOwnAiConversations({
    db,
    runner,
    askable: () => [PAIRING],
    citationsOf: () => [],
    conversationGrant: () => ({
      launch: { command: "incarnamind", args: [], env: {} },
      end: async () => undefined,
    }),
    consented: async () => true,
    heldBack: () => null,
    titleOf: () => "Harbour notes",
    noteStatus: () => () => ({ title: "Harbour notes", deleted: false }),
    agentName: () => "Claude Code",
    onReachChange: () => () => undefined,
    turned: () => undefined,
    moded: () => undefined,
    now: () => new Date(Date.UTC(2026, 11, 3, 0, 0, ++seq)).toISOString(),
    newId: () => `id-${++ids}`,
    lifetime: lifetime.signal,
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  });
  return { conversations, db, lifetime };
}

describe("chooseMode waiter settlement", () => {
  // protects=choosing a mode twice rapidly or stopping a run while chooseMode awaits the agent settles the waiter immediately instead of hanging for MODE_ANSWER_MS; fails_when=the superseded or interrupted chooseMode stays pending until the 3-second timeout fires
  it("settles superseded and interrupted chooseMode promises immediately without waiting for timeout", async () => {
    vi.useFakeTimers();
    try {
      let releaseRun = () => {};
      const heard: string[] = [];
      let listenerReady = false;
      const runner: OwnAiRunner = {
        installed: async () => true,
        choosesModes: () => true,
        status: async () => ({ kind: "ready" }),
        run: async (request) => {
          request.started?.();
          request.progress?.({ kind: "mode", mode: "default" });
          const unhear = request.modes?.hear((mode) => {
            heard.push(mode);
          });
          listenerReady = true;
          try {
            await new Promise<void>((resolve) => {
              releaseRun = resolve;
              request.signal.addEventListener("abort", () => resolve(), { once: true });
            });
          } finally {
            unhear?.();
          }
          return { kind: "finished", reply: "Done." };
        },
        purge: async () => true,
      };

      const { conversations, db, lifetime } = setupConversations(runner);
      try {
        const started = await conversations.ask({ mindId: "mind-1", words: "Work on this" });
        expect(started.kind).toBe("started");
        if (started.kind !== "started") return;
        const { conversationId } = started;

        while (!listenerReady) {
          await Promise.resolve();
        }

        // 1. Rapid consecutive chooseMode calls: the first must resolve immediately when superseded.
        let firstSettled = false;
        const firstChoose = conversations.chooseMode("mind-1", conversationId, "auto").then(() => {
          firstSettled = true;
        });
        let secondSettled = false;
        const secondChoose = conversations
          .chooseMode("mind-1", conversationId, "default")
          .then(() => {
            secondSettled = true;
          });

        await Promise.resolve();
        await Promise.resolve();
        expect(firstSettled).toBe(true);
        expect(secondSettled).toBe(false);
        expect(heard).toEqual(["auto", "default"]);

        // 2. Ending the run while chooseMode is still waiting must settle it immediately.
        releaseRun();
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
        expect(secondSettled).toBe(true);
        await Promise.all([firstChoose, secondChoose]);
      } finally {
        lifetime.abort();
        db.close();
      }
    } finally {
      vi.useRealTimers();
    }
  });
});
