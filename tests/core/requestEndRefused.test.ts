/** How a request ended, when storage refuses to write it down (#5195). */
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { DATABASE_FILE } from "../../src/core";
import type { OwnAiRunner } from "../../src/core/adapters";
import { ALL_SHARED_ID, type NoteTurnEvent } from "../../src/core/api";
import { openDatabase } from "../../src/core/storage";
import { agentsAdapter } from "../helpers/agents";
import { createTempDataFolder, startCore } from "../helpers/core";

const REPLY = "Berth 2 reopened in March.";

const closers: (() => void)[] = [];
afterEach(() => {
  for (const close of closers.splice(0)) close();
});

/** A Note whose request is answered while `refused` can't be written. */
async function answered(refused: string) {
  const ownAi: OwnAiRunner = {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    choosesModes: () => true,
    purge: async () => true,
    async run(request) {
      request.started?.();
      return { kind: "finished", reply: REPLY };
    },
  };
  const dataDir = await createTempDataFolder();
  const agents = await agentsAdapter(dataDir);
  const core = startCore(dataDir, { ownAi, agents });
  closers.push(() => core.close());
  await core.setAgentsEnabled(true);
  await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [ALL_SHARED_ID],
    propose: true,
  });
  core.on("consent.requested", (request) => {
    void core.respondToConsent(request.requestId, true);
  });
  const note = await core.createMind({ title: "Harbour report" });
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  closers.push(() => db.close());
  db.run(`CREATE TRIGGER refuse BEFORE ${refused}`);
  const events: NoteTurnEvent[] = [];
  core.on("agents.noteTurn", (event) => events.push(event));
  const start = await core.askInNote({
    mindId: note.id,
    conversationId: null,
    words: "What about the berths?",
  });
  if (start.kind !== "started") throw new Error(`It didn't start: ${start.kind}`);
  await vi.waitFor(() => expect(events.at(-1)?.state).not.toBe("working"));
  const stored = () =>
    db.get<{ outcome: string; reply: string }>("SELECT outcome, reply FROM own_ai_turns");
  return {
    core,
    conversationId: start.conversationId,
    told: events.at(-1),
    stored,
    shown: async (on = core) =>
      (await on.noteTurnsForMind(note.id)).map(({ outcome, reply }) => ({ outcome, reply })),
    allow: () => db.run("DROP TRIGGER refuse"),
    reopen: () => {
      core.close();
      const again = startCore(dataDir, { ownAi, agents });
      closers.push(() => again.close());
      return again;
    },
  };
}

const REFUSED_END = `UPDATE ON own_ai_turns WHEN OLD.outcome = 'working' AND NEW.outcome = 'landed'
  BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END`;

// protects=a request whose end the full disk refuses ends for the User with its reply, in the window that asked and in a Note opened again, and is stored by itself once there is room (#5195); fails_when=it stays working until the next start, which then says it was stopped, or its reply is gone
test("a request whose end can't be stored ends all the same, and is stored once it can be", async () => {
  const { told, stored, shown, allow, reopen } = await answered(REFUSED_END);
  expect(told).toMatchObject({ state: "landed", reply: REPLY });
  expect(stored()?.outcome).toBe("working");
  expect(await shown()).toEqual([{ outcome: "landed", reply: REPLY }]);

  allow();
  await vi.waitFor(() => expect(stored()).toEqual({ outcome: "landed", reply: REPLY }));
  expect(await shown(reopen())).toEqual([{ outcome: "landed", reply: REPLY }]);
});

// protects=an end still waiting to be stored is stored as the app quits (#5195); fails_when=quitting right after leaves the request without its reply
test("quitting stores an end that waited", async () => {
  const { shown, allow, reopen } = await answered(REFUSED_END);
  allow();
  expect(await shown(reopen())).toEqual([{ outcome: "landed", reply: REPLY }]);
});

// protects=a conversation deleted while its request's end waited keeps no word of it (#5195); fails_when=the reply is written into the deleted conversation's record
test("an end that waited isn't written into a conversation deleted meanwhile", async () => {
  const { core, conversationId, stored, allow } = await answered(REFUSED_END);
  await core.deleteNoteConversation(conversationId);
  allow();
  core.close();
  expect(stored()?.reply).toBe("");
});

// protects=what else is written of a request never keeps its end from the User (#4303, #5195); fails_when=an AI use that can't be written leaves the request working
test("a request ends also when its AI use can't be written", async () => {
  const { told, stored } = await answered(`INSERT ON ai_use BEGIN
    SELECT RAISE(ABORT, 'no such Note'); END`);
  expect(told).toMatchObject({ state: "landed", reply: REPLY });
  expect(stored()).toEqual({ outcome: "landed", reply: REPLY });
});
