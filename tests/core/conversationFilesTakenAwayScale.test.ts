/**
 * Taking text away at scale (#4392): with 2,000 Documents laid out in 20 conversations, how long
 * until nothing taken away is readable under any conversation folder, when the User deletes a
 * Document, walls a Folder, unshares everything or revokes the program. Each is run with copies
 * deleted one by one, as before, and with folders moved aside; the clock numbers are printed for
 * the pull request.
 */

import { mkdir, readdir, readFile, rename, rmdir, unlink, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import type { OwnAiRunner } from "../../src/core/adapters";
import type { ConversationFilesAdapter } from "../../src/core/agents/conversationFilesAdapter";
import { ALL_SHARED_ID, type NoteRequestStart, type NoteTurnEvent } from "../../src/core/api";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { type AsideBin, createAsideBin, REMOVING_DIR } from "../../src/main/conversationFilesAside";
import { buildAgentShim, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { buildSyntheticLibrary, snapshotFiles } from "../helpers/conversationFilesScale";
import { createTempDataFolder } from "../helpers/core";

const DOCUMENTS = 2000;
const CONVERSATIONS = 20;
const FOLDERS = 40;
// 8 KB of text each keeps the 20 conversations' copies under the 2 GiB cap, past which the oldest
// would be evicted while the rest are laid out.
const TEXT_BYTES = 8 * 1024;

/** Copies are deleted one by one, as they were before folders were moved aside. */
const oneByOne: AsideBin = {
  moveAside: async () => false,
  finish: async () => undefined,
  settled: async () => undefined,
};

async function setup() {
  await buildAgentShim();
  const conversationsDir = await createTempDataFolder();
  const folderOf = async (key: string) => {
    const dir = join(conversationsDir, key);
    await mkdir(dir, { recursive: true });
    return dir;
  };
  const runner: OwnAiRunner = {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    choosesModes: () => true,
    folder: folderOf,
    purge: async () => true,
    async run(request) {
      request.started?.();
      return { kind: "finished", reply: "Ready." };
    },
  };
  const moving = createAsideBin();
  let bin: AsideBin = oneByOne;
  const aside: AsideBin = {
    moveAside: (target, root) => bin.moveAside(target, root),
    finish: (root) => bin.finish(root),
    settled: () => moving.settled(),
  };
  const base = createConversationFilesStore({
    folderOf,
    conversationsRoot: () => conversationsDir,
    aside,
  });
  const finished = new Map<string, number>();
  const timed = async (key: string, run: () => Promise<unknown>) => {
    try {
      await run();
    } finally {
      finished.set(key, performance.now());
    }
  };
  const remove = base.remove;
  if (!remove) throw new Error("The store has no remove");
  const store: ConversationFilesAdapter = {
    ...base,
    remove: (...args) => timed(args[0], () => remove(...args)),
    clear: (key) => timed(key, () => base.clear(key)),
  };
  const { core, dataDir } = await startAgentsCore(
    checkingModel({}),
    { ownAi: runner, conversationFiles: true, conversationFilesStore: store },
    { modelSetUp: false },
  );
  onTestFinished(async () => {
    await moving.settled();
    await core.close();
  });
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
  const takeArm = (arm: "one by one" | "moved aside") => {
    bin = arm === "moved aside" ? moving : oneByOne;
  };
  return { core, dataDir, conversationsDir, events, pairing, finished, takeArm, moving };
}

function ended(start: NoteRequestStart, events: NoteTurnEvent[]): Promise<void> {
  if (start.kind !== "started") throw new Error(`Expected a started request, got ${start.kind}`);
  const isEnd = (event: NoteTurnEvent) =>
    event.turnId === start.turnId &&
    (event.state === "landed" || event.state === "failed" || event.state === "stopped");
  return new Promise((resolve, reject) => {
    const check = () => {
      const end = events.find(isEnd);
      if (!end) return setTimeout(check, 10);
      if (end.state !== "landed") reject(new Error(`The request ${end.state}`));
      else resolve();
    };
    check();
  });
}

/** Every copy under each conversation folder, with what identifies its bytes on disk. */
async function copiesOf(conversationsDir: string, ids: readonly string[]) {
  const all = new Map<string, Map<string, string>>();
  for (const id of ids) {
    const { files } = await snapshotFiles(join(conversationsDir, id));
    all.set(id, new Map([...files].map(([path, at]) => [path.split("\\").join("/"), at])));
  }
  return all;
}

const isCopy = (path: string) => /\/(Report|报告)-\d+\.txt$/.test(path);
const isIndex = (path: string) => basename(path) === "INDEX.txt";

describe("taking text away from 20 conversations of 2,000 Documents (#4392)", () => {
  it.each(["one by one", "moved aside"] as const)(
    "leaves nothing taken away readable and keeps the rest as it was, %s",
    async (arm) => {
      const world = await setup();
      world.takeArm(arm);
      const { core, conversationsDir, events, pairing, finished } = world;
      const library = await buildSyntheticLibrary(
        core,
        world.dataDir,
        await createTempDataFolder(),
        DOCUMENTS,
        FOLDERS,
        Array.from({ length: DOCUMENTS }, () => TEXT_BYTES),
      );
      const walled = library.folderIds[0];
      if (!walled) throw new Error("No Folder to wall");
      const walledCopy = (path: string) => {
        const n = Number(/-(\d+)\.txt$/.exec(path)?.[1]);
        return isCopy(path) && n % FOLDERS === 0;
      };
      const mind = await core.createMind({ title: "Scale Note" });
      const ask = async (conversationId: string | null) => {
        const start = await core.askInNote({
          mindId: mind.id,
          pairingId: pairing.id,
          conversationId,
          words: "Read my Library.",
        });
        await ended(start, events);
        if (start.kind !== "started") throw new Error("Expected a started request");
        return start.conversationId;
      };

      // A request starts before all its copies are written; the rest follow in the background.
      const allLaidOut = async (ids: readonly string[], count: number) => {
        const startedAt = Date.now();
        for (;;) {
          const laid = await copiesOf(conversationsDir, ids);
          if (
            [...laid.values()].every((copies) => [...copies.keys()].filter(isCopy).length === count)
          ) {
            return;
          }
          if (Date.now() - startedAt > 600_000) throw new Error("Copies not all laid out");
          await new Promise((resolve) => setTimeout(resolve, 200));
        }
      };

      const timeUntilGone = async (
        ids: readonly string[],
        act: () => Promise<void>,
        gone: (path: string) => boolean,
      ) => {
        const before = await copiesOf(conversationsDir, ids);
        finished.clear();
        const startedAt = performance.now();
        await act();
        while (ids.some((id) => !finished.has(id))) {
          if (performance.now() - startedAt > 120_000)
            throw new Error("Not every conversation done");
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
        const ms = Math.max(...ids.map((id) => finished.get(id) ?? 0)) - startedAt;
        const after = await copiesOf(conversationsDir, ids);
        let goneCount = 0;
        for (const id of ids) {
          const was = before.get(id) ?? new Map<string, string>();
          const now = after.get(id) ?? new Map<string, string>();
          const indexes = await Promise.all(
            [...now.keys()]
              .filter(isIndex)
              .map((path) => readFile(join(conversationsDir, id, path), "utf8")),
          );
          for (const [path, at] of was) {
            if (!isCopy(path)) continue;
            if (gone(path)) {
              goneCount += 1;
              expect(now.has(path), `${path} still readable`).toBe(false);
              const name = basename(path);
              expect(
                indexes.some((text) => text.includes(name)),
                `${name} still listed`,
              ).toBe(false);
            } else {
              expect(now.get(path), `${path} not kept as it was`).toBe(at);
            }
          }
        }
        return { ms: Math.round(ms), gone: goneCount };
      };

      const ids: string[] = [];
      for (let n = 0; n < CONVERSATIONS; n += 1) ids.push(await ask(null));
      await allLaidOut(ids, DOCUMENTS);

      const deleted = library.documentIds[1];
      if (!deleted) throw new Error("No Document to delete");
      const deletion = await timeUntilGone(
        ids,
        async () => {
          await core.deleteDocument(deleted);
        },
        (path) => isCopy(path) && /-1\.txt$/.test(path),
      );
      expect(deletion.gone).toBe(CONVERSATIONS);
      const shown = DOCUMENTS - DOCUMENTS / FOLDERS - 1;

      const wall = await timeUntilGone(
        ids,
        async () => {
          await core.updateLibraryGroup(walled, {
            name: "Folder 0",
            description: "",
            keepInside: true,
          });
        },
        walledCopy,
      );
      expect(wall.gone).toBe((DOCUMENTS / FOLDERS) * CONVERSATIONS);

      const unshare = await timeUntilGone(
        ids,
        async () => {
          await core.updateAgent(pairing.id, { folderIds: [] });
        },
        isCopy,
      );
      expect(unshare.gone).toBe(shown * CONVERSATIONS);

      await core.updateAgent(pairing.id, { folderIds: [ALL_SHARED_ID] });
      for (const id of ids) await ask(id);
      await allLaidOut(ids, shown);
      const revoke = await timeUntilGone(
        ids,
        async () => {
          await core.revokeConsent("hosted-agents", `agent:${pairing.id}`);
        },
        isCopy,
      );
      expect(revoke.gone).toBe(shown * CONVERSATIONS);
      console.info(
        `${process.platform} | ${arm} | delete a Document ${deletion.ms} ms | wall a Folder ${wall.ms} ms | unshare everything ${unshare.ms} ms | revoke the program ${revoke.ms} ms`,
      );
      await world.moving.settled();
      expect(await readdir(join(conversationsDir, REMOVING_DIR)).catch(() => [])).toEqual([]);
    },
    1_500_000,
  );

  it("measures where moving a folder aside beats deleting its copies one by one", async () => {
    const root = await createTempDataFolder();
    await mkdir(join(root, REMOVING_DIR));
    const fill = async (dir: string, count: number) => {
      await mkdir(dir);
      for (let n = 0; n < count; n += 1) {
        await writeFile(join(dir, `Report-${n}.txt`), "x".repeat(4000));
      }
    };
    const median = (values: number[]) => values.sort((a, b) => a - b)[values.length >> 1] ?? 0;
    const rows: string[] = [];
    for (const count of [1, 2, 4, 16, 64]) {
      const oneByOne: number[] = [];
      const aside: number[] = [];
      for (let rep = 0; rep < 9; rep += 1) {
        const dir = join(root, `one-${count}-${rep}`);
        await fill(dir, count);
        let at = performance.now();
        await Promise.all(
          Array.from({ length: count }, (_, n) => unlink(join(dir, `Report-${n}.txt`))),
        );
        await rmdir(dir);
        oneByOne.push(performance.now() - at);
        const moved = join(root, `aside-${count}-${rep}`);
        await fill(moved, count);
        at = performance.now();
        await rename(moved, join(root, REMOVING_DIR, `${count}-${rep}`));
        aside.push(performance.now() - at);
      }
      rows.push(
        `${process.platform} | ${count} copies | one by one ${median(oneByOne).toFixed(2)} ms | moved aside ${median(aside).toFixed(2)} ms`,
      );
    }
    console.info(rows.join("\n"));
  });
});
