/**
 * A layout that waits behind a removal of copies that fails (#4392): the copies are cleared whole
 * in the removal's own turn, so what waits lays out again after the clear, and its program starts
 * with every file it may read and none it may not. Each case reads what the program found in its
 * folder as it started, or the conversations folder once the layout is done.
 */
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildAgentShim } from "../helpers/agents";
import {
  connectProgram,
  filesUnder,
  startWorld,
  turnEnd,
  type World,
} from "../helpers/conversationFilesWorld";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";

const HARBOUR = { name: "Harbour", text: "qd0v1q" };
const LEDGER = { name: "Ledger", text: "qd0v3q" };

const holds = (files: ReadonlyMap<string, string>, doc: { name: string; text: string }) =>
  [...files].some(([path, text]) => path.includes(doc.name) || text.includes(doc.text));

async function setUp(notes = 1) {
  await buildAgentShim();
  const world = await startWorld();
  const alpha = await world.core.createLibraryGroup({ name: "Alpha", description: "" });
  const src = await createSourceFolder();
  const [harbour, ledger] = await addAndProcess(world.core, [
    await writeSourceFile(src, "Harbour.md", `# Harbour\n\nThe fact ${HARBOUR.text} holds.\n`),
    await writeSourceFile(src, "Ledger.md", `# Ledger\n\nThe fact ${LEDGER.text} holds.\n`),
  ]);
  if (!harbour || !ledger) throw new Error("Could not add the Documents");
  for (const doc of [harbour, ledger]) await world.core.assignDocumentGroup(doc.id, alpha.id);
  const pairingId = await connectProgram(world, "claude-code", [alpha.id]);
  const conversations: { mindId: string; conversationId: string }[] = [];
  for (let n = 0; n < notes; n += 1) {
    const mind = await world.core.createMind({ title: `Brief ${n}`, folderId: alpha.id });
    const start = await world.core.askInNote({ mindId: mind.id, pairingId, words: "Summarise." });
    if (start.kind !== "started") throw new Error(`Not started: ${start.kind}`);
    await turnEnd(world, start);
    const first = world.seen.at(-1);
    if (!first || !holds(first.files, HARBOUR) || !holds(first.files, LEDGER)) {
      throw new Error("The first request did not find both copies");
    }
    conversations.push({ mindId: mind.id, conversationId: start.conversationId });
  }
  return { world, harbour, pairingId, conversations };
}

/** Sends in each conversation with its layout held at its write, so it is running at the change. */
async function sendHeld(world: World, pairingId: string, mindIds: readonly string[]) {
  const starts = [];
  for (const [n, mindId] of mindIds.entries()) {
    world.faults.holdNextSync = true;
    const start = await world.core.askInNote({ mindId, pairingId, words: "Go on." });
    if (start.kind !== "started") throw new Error(`Not started: ${start.kind}`);
    await expect.poll(() => world.syncsHeld()).toBe(n + 1);
    starts.push(start);
  }
  return starts;
}

const reset = (world: World) => {
  world.faults.failRemoves = false;
  world.faults.failClears = false;
  world.faults.refusing.clear();
  world.faults.holdRemoves = false;
  world.releaseRemoves();
  world.releaseSync();
};

describe("a layout waiting behind a removal of copies that fails (#4392)", () => {
  // protects=when the reach watcher's removal of a copy taken away fails while a Send's layout waits behind it, the copies are cleared whole before that layout runs again, so the program starts with the copies it may still read and without the one taken away (#4392); fails_when=the program starts with its folder cleared under it, or told its files could not be laid out, or with the copy taken away
  it.each([1, 2])("%i Send(s) waiting start with the copies they may still read", async (n) => {
    const { world, harbour, pairingId, conversations } = await setUp(n);
    try {
      const starts = await sendHeld(
        world,
        pairingId,
        conversations.map((each) => each.mindId),
      );
      world.faults.failRemoves = true;
      await world.core.assignDocumentGroup(harbour.id, null);
      const ends = await Promise.all(starts.map((start) => turnEnd(world, start)));
      for (const end of ends) expect(end).toMatchObject({ state: "landed", problem: null });
      for (const { conversationId } of conversations) {
        const runs = world.seen.filter((each) => each.conversationKey === conversationId);
        const seen = runs.at(-1);
        if (!seen || runs.length !== 2) throw new Error("The Send did not run once");
        expect(holds(seen.files, LEDGER)).toBe(true);
        expect(holds(seen.files, HARBOUR)).toBe(false);
        const now = await filesUnder(seen.folder, seen.folder);
        expect(holds(now, LEDGER)).toBe(true);
        expect(holds(now, HARBOUR)).toBe(false);
      }
      expect(world.logged).toContainEqual({
        level: "warn",
        event: "agents.conversationFiles.narrowFailed",
      });
    } finally {
      reset(world);
      await world.close();
    }
  });

  // protects=when the clear after a failed removal fails as well, the Send waiting behind it is told its files could not be laid out, as any Send whose layout fails (#4392); fails_when=the Send lands as if its files were laid out among copies it may not read
  it("says the files could not be laid out when the clear fails too", async () => {
    const { world, harbour, pairingId, conversations } = await setUp();
    try {
      const [start] = await sendHeld(world, pairingId, [conversations[0]?.mindId ?? ""]);
      if (!start) throw new Error("No Send");
      world.faults.failRemoves = true;
      world.faults.failClears = true;
      await world.core.assignDocumentGroup(harbour.id, null);
      expect(await turnEnd(world, start)).toMatchObject({
        state: "landed",
        problem: "files-unavailable",
      });
      expect(world.seen.at(-1)?.conversationKey).toBe(conversations[0]?.conversationId);
    } finally {
      reset(world);
      await world.close();
    }
  });

  // protects=a layout made while the User types that waits behind a removal that fails lays out again after the clear, with the copies the program may still read (#4392); fails_when=the copy taken away is laid out, or nothing is
  it("lays out again for typing, after the clear", async () => {
    const { world, harbour, pairingId, conversations } = await setUp();
    const [only] = conversations;
    if (!only) throw new Error("No conversation");
    try {
      world.faults.holdNextSync = true;
      const typing = world.core.typedInNote({
        mindId: only.mindId,
        pairingId,
        conversationId: only.conversationId,
      });
      await expect.poll(() => world.syncHeld()).toBe(true);
      world.faults.failRemoves = true;
      await world.core.assignDocumentGroup(harbour.id, null);
      await typing;
      await expect
        .poll(async () => {
          const files = await filesUnder(world.conversationsDir, world.conversationsDir);
          return [holds(files, LEDGER), holds(files, HARBOUR)];
        })
        .toEqual([true, false]);
      expect(world.cleared).toContain(only.conversationId);
    } finally {
      reset(world);
      await world.close();
    }
  });

  // protects=a Send stopped, or the app quit, while its layout waits behind a removal that fails leaves no copy taken away on disk, now or at the next start (#4392); fails_when=the copy taken away is still on disk
  it.each(["stopped", "quit"] as const)("leaves no copy taken away once %s", async (how) => {
    const { world, harbour, pairingId, conversations } = await setUp();
    const [only] = conversations;
    if (!only) throw new Error("No conversation");
    try {
      const [start] = await sendHeld(world, pairingId, [only.mindId]);
      if (!start) throw new Error("No Send");
      world.faults.holdRemoves = true;
      world.faults.failRemoves = true;
      await world.core.assignDocumentGroup(harbour.id, null);
      await expect.poll(() => world.removed.includes(only.conversationId)).toBe(true);
      if (how === "stopped") {
        await world.core.stopInNote(only.conversationId);
        world.releaseRemoves();
        expect((await turnEnd(world, start))?.state).toBe("stopped");
      } else {
        // The quit waits for the removal it finds running, which fails once let go.
        const restarting = world.restart(async () => reset(world));
        world.releaseRemoves();
        await restarting;
      }
      await expect
        .poll(async () =>
          holds(await filesUnder(world.conversationsDir, world.conversationsDir), HARBOUR),
        )
        .toBe(false);
    } finally {
      reset(world);
      await world.close();
    }
  });

  // protects=removals that fail in many conversations at once, each waiting to clear again, hold none of the slots the conversations share while they wait, so a conversation whose folder can be written has its copy taken away at once (#4392); fails_when=that copy is still on disk after the first retry would have started
  it("takes a copy away at once while other conversations wait to clear again", async () => {
    const { world, harbour, pairingId, conversations } = await setUp(17);
    const [writable, ...refusing] = conversations;
    if (!writable) throw new Error("No conversation");
    const running: { start: Awaited<ReturnType<World["core"]["askInNote"]>>; release(): void }[] =
      [];
    try {
      // Each with a request running, so each is passed over at once rather than in turn.
      for (const { mindId } of conversations) {
        const gate = world.gateNext();
        const start = await world.core.askInNote({ mindId, pairingId, words: "Go on." });
        if (start.kind !== "started") throw new Error(`Not started: ${start.kind}`);
        await gate.entered;
        running.push({ start, release: gate.release });
      }
      for (const each of refusing) world.faults.refusing.add(each.conversationId);
      await world.core.assignDocumentGroup(harbour.id, null);
      const folder = join(world.conversationsDir, writable.conversationId);
      await expect
        .poll(async () => holds(await filesUnder(folder, folder), HARBOUR), { timeout: 1_500 })
        .toBe(false);
    } finally {
      reset(world);
      for (const each of running) each.release();
      await Promise.all(running.map((each) => turnEnd(world, each.start)));
      await world.close();
    }
  });
});
