/**
 * Taking text away at scale (#4392): with 2,000 Documents laid out in 20 conversations, how long
 * until nothing taken away is readable under the conversation used last, and under all of them,
 * when the User deletes a Document, walls a Folder, unshares everything or revokes the program.
 * The conversation used last goes first; where its time goes is printed for the pull request.
 */

import { mkdir, readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { OwnAiRunner } from "../../src/core/adapters";
import type { ConversationFilesAdapter } from "../../src/core/agents/conversationFilesAdapter";
import { REACH_SETTLE_MS } from "../../src/core/agents/conversationFilesReachWatch";
import { ALL_SHARED_ID, type NoteRequestStart, type NoteTurnEvent } from "../../src/core/api";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { MANIFEST_FILE } from "../../src/main/conversationFilesIo";
import { buildAgentShim, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { buildSyntheticLibrary, snapshotFiles } from "../helpers/conversationFilesScale";
import { createTempDataFolder } from "../helpers/core";

/** Every file call the store makes while `on`, with the path it named and when it ran. */
const disk = vi.hoisted(() => ({
  on: false,
  calls: [] as { op: string; path: string; start: number; end: number }[],
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  const note = (op: string, path: unknown, start: number) => {
    if (disk.on) disk.calls.push({ op, path: String(path), start, end: performance.now() });
  };
  const timed =
    <F extends (...args: never[]) => Promise<unknown>>(op: string, fn: F) =>
    async (...args: Parameters<F>) => {
      const start = performance.now();
      try {
        return await fn(...args);
      } finally {
        note(op, args[0], start);
      }
    };
  // A write is timed from its open to its close, whether it is renamed into place after or not.
  const open = async (...args: Parameters<typeof real.open>) => {
    const start = performance.now();
    const handle = await real.open(...args);
    const close = handle.close.bind(handle);
    handle.close = async () => {
      await close();
      note("write", args[0], start);
    };
    return handle;
  };
  const wrapped = {
    ...real,
    open,
    rename: timed("rename", real.rename),
    unlink: timed("unlink", real.unlink),
    rm: timed("rm", real.rm),
  } as typeof real;
  return { ...wrapped, default: wrapped };
});

const DOCUMENTS = 2000;
const CONVERSATIONS = 20;
const FOLDERS = 40;
// 8 KB of text each keeps the 20 conversations' copies under the 2 GiB cap, past which the oldest
// would be evicted while the rest are laid out.
const TEXT_BYTES = 8 * 1024;
const STATE_FILE = "conversation-files-dirs.json";

/** Changes after which the watch looks at reach again, as it is wired in the core. */
const NARROWING = [
  "documents.removed",
  "documents.moved",
  "library.changed",
  "library.assignments",
  "agents.changed",
] as const;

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
  const base = createConversationFilesStore({
    folderOf,
    conversationsRoot: () => conversationsDir,
    stateFile: join(await createTempDataFolder(), STATE_FILE),
  });
  /** When each conversation's removal began and ended, and how long its index took to render. */
  const passes = new Map<string, { start: number; end: number; renderMs: number }>();
  const timed = async (key: string, run: (render: () => number) => Promise<unknown>) => {
    const pass = { start: performance.now(), end: 0, renderMs: 0 };
    passes.set(key, pass);
    try {
      await run(() => pass.renderMs);
    } finally {
      pass.end = performance.now();
    }
    return pass;
  };
  const remove = base.remove;
  if (!remove) throw new Error("The store has no remove");
  const store: ConversationFilesAdapter = {
    ...base,
    remove: async (key, gone, listings, renderIndex, ...rest) => {
      await timed(key, async () => {
        const pass = passes.get(key);
        await remove(
          key,
          gone,
          listings,
          (sizes) => {
            const at = performance.now();
            try {
              return renderIndex(sizes);
            } finally {
              if (pass) pass.renderMs += performance.now() - at;
            }
          },
          ...rest,
        );
      });
    },
    clear: async (key) => {
      await timed(key, () => base.clear(key));
    },
  };
  const { core, dataDir } = await startAgentsCore(
    checkingModel({}),
    // The app's own clock: which conversation was used last is told by when it was laid out.
    {
      ownAi: runner,
      conversationFiles: true,
      conversationFilesStore: store,
      now: () => new Date(),
    },
    { modelSetUp: false },
  );
  onTestFinished(async () => {
    disk.on = false;
    await core.close();
  });
  core.on("consent.requested", (request) => {
    void core.respondToConsent(request.requestId, true);
  });
  await core.setAgentsEnabled(true);
  const events: NoteTurnEvent[] = [];
  core.on("agents.noteTurn", (event) => events.push(event));
  const changedAt: number[] = [];
  for (const name of NARROWING) core.on(name, () => changedAt.push(performance.now()));
  const { pairing } = await core.connectAgent({
    name: "Agent",
    client: "claude-code",
    folderIds: [ALL_SHARED_ID],
    propose: true,
  });
  return { core, dataDir, conversationsDir, events, pairing, passes, changedAt };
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
const ms = (value: number) => Math.round(value);

/** Where one conversation's removal spent its time, from the file calls made within it. */
function partsOf(id: string, window: { start: number; end: number }) {
  const within = disk.calls.filter(
    (call) => call.start >= window.start - 1 && call.end <= window.end + 1,
  );
  const ofConversation = within.filter((call) => call.path.includes(id));
  const sum = (calls: typeof within) =>
    calls.reduce((total, call) => total + call.end - call.start, 0);
  const span = (calls: typeof within) =>
    calls.length === 0
      ? 0
      : Math.max(...calls.map((call) => call.end)) - Math.min(...calls.map((call) => call.start));
  const deletes = ofConversation.filter((call) => call.op === "unlink" || call.op === "rm");
  const writes = (match: (path: string) => boolean) =>
    within.filter((call) => (call.op === "write" || call.op === "rename") && match(call.path));
  return {
    deletes: `${deletes.length} in ${ms(span(deletes))} ms`,
    index: ms(sum(writes((path) => path.includes(id) && path.includes("INDEX.txt")))),
    manifest: ms(sum(writes((path) => path.includes(id) && path.includes(MANIFEST_FILE)))),
    state: ms(sum(writes((path) => path.includes(STATE_FILE)))),
  };
}

describe("taking text away from 20 conversations of 2,000 Documents (#4392)", () => {
  it("takes it from the conversation used last first, and from every one, keeping the rest as it was", async () => {
    const world = await setup();
    const { core, conversationsDir, events, pairing, passes, changedAt } = world;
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

    const rows: string[] = [];
    const timeUntilGone = async (
      name: string,
      ids: readonly string[],
      act: () => Promise<unknown>,
      gone: (path: string) => boolean,
    ) => {
      const before = await copiesOf(conversationsDir, ids);
      passes.clear();
      changedAt.length = 0;
      disk.calls.length = 0;
      disk.on = true;
      const startedAt = performance.now();
      await act();
      const actMs = performance.now() - startedAt;
      while (ids.some((id) => !passes.get(id)?.end)) {
        if (performance.now() - startedAt > 120_000) throw new Error("Not every conversation done");
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      disk.on = false;
      const byStart = [...passes.entries()].sort(([, a], [, b]) => a.start - b.start);
      const [firstId, first] = byStart[0] ?? [];
      if (!firstId || !first) throw new Error("No conversation done");
      expect(firstId, "the conversation used last goes first").toBe(ids.at(-1));
      const settledAt = (changedAt[0] ?? startedAt) + REACH_SETTLE_MS;
      const parts = partsOf(firstId, first);
      rows.push(
        `${process.platform} | ${name} | first ${ms(first.end - startedAt)} ms | all ${ms(Math.max(...[...passes.values()].map((pass) => pass.end)) - startedAt)} ms | ` +
          `the change ${ms(actMs)} ms, ${first.start < settledAt ? "cleared at once with no reach pass" : `settle ${REACH_SETTLE_MS} ms, reach and plan ${ms(first.start - settledAt)} ms`}, ` +
          `removal ${ms(first.end - first.start)} ms: deletes ${parts.deletes}, index render ${ms(first.renderMs)} ms, ` +
          `index write ${parts.index} ms, manifest write ${parts.manifest} ms, state write ${parts.state} ms`,
      );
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
            const fileName = basename(path);
            expect(
              indexes.some((text) => text.includes(fileName)),
              `${fileName} still listed`,
            ).toBe(false);
          } else {
            expect(now.get(path), `${path} not kept as it was`).toBe(at);
          }
        }
      }
      return goneCount;
    };

    const ids: string[] = [];
    for (let n = 0; n < CONVERSATIONS; n += 1) ids.push(await ask(null));
    await allLaidOut(ids, DOCUMENTS);

    const deleted = library.documentIds[1];
    if (!deleted) throw new Error("No Document to delete");
    expect(
      await timeUntilGone(
        "delete a Document",
        ids,
        () => core.deleteDocument(deleted),
        (path) => isCopy(path) && /-1\.txt$/.test(path),
      ),
    ).toBe(CONVERSATIONS);
    const shown = DOCUMENTS - DOCUMENTS / FOLDERS - 1;

    expect(
      await timeUntilGone(
        "wall a Folder",
        ids,
        () =>
          core.updateLibraryGroup(walled, { name: "Folder 0", description: "", keepInside: true }),
        walledCopy,
      ),
    ).toBe((DOCUMENTS / FOLDERS) * CONVERSATIONS);

    expect(
      await timeUntilGone(
        "unshare everything",
        ids,
        () => core.updateAgent(pairing.id, { folderIds: [] }),
        isCopy,
      ),
    ).toBe(shown * CONVERSATIONS);

    await core.updateAgent(pairing.id, { folderIds: [ALL_SHARED_ID] });
    for (const id of ids) await ask(id);
    await allLaidOut(ids, shown);
    expect(
      await timeUntilGone(
        "revoke the program",
        ids,
        () => core.revokeConsent("hosted-agents", `agent:${pairing.id}`),
        isCopy,
      ),
    ).toBe(shown * CONVERSATIONS);
    console.info(rows.join("\n"));
  }, 1_500_000);
});
