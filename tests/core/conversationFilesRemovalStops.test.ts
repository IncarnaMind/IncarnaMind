/**
 * A removal never waits for a layout (#4392): it tells the layout running in that conversation to
 * stop, runs, and the layout runs again behind it. A Send waiting on that layout starts with every
 * file it may read and none taken away, and a copy taken away is gone within 2 s of the change
 * however long the layout would take.
 */

import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { setMindScope } from "../../src/shared/mindScope";
import {
  ended,
  startConversationFilesCore,
  startTypedNote,
} from "../helpers/conversationFilesCore";
import { buildSyntheticLibrary } from "../helpers/conversationFilesScale";
import { filesUnder } from "../helpers/conversationFilesWorld";
import { createTempDataFolder } from "../helpers/core";
import { connectToMind } from "../helpers/mindClient";

type Env = Awaited<ReturnType<typeof startConversationFilesCore>>;

const TAKEN_AWAY_WITHIN_MS = 2_000;
/** Longer than a removal may wait: a layout that ignored a stop would still hold it. */
const SLOW_LAYOUT_MS = 5_000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The Documents, by their number in the synthetic library, whose text a conversation holds. */
async function documentsIn(env: Env, conversationId: string): Promise<number[]> {
  const folder = join(env.conversationsDir, conversationId);
  const text = [...(await filesUnder(folder, folder)).values()].join("\n");
  const found = new Set<number>();
  for (const match of text.matchAll(/(?:Document (\d+), line 1:|文档(\d+)第1行)/g)) {
    found.add(Number(match[1] ?? match[2]));
  }
  return [...found].sort((a, b) => a - b);
}

/**
 * Every layout from now on takes `SLOW_LAYOUT_MS` before it writes, unless a removal tells it to
 * stop, as a long write would end at its next step.
 */
function slowLayouts(env: Pick<Env, "hooks">) {
  const reached: (() => void)[] = [];
  const seen = { started: 0, stopped: 0 };
  env.hooks.beforeSync = async (_key, _index, stopped) => {
    seen.started += 1;
    for (const resolve of reached.splice(0)) resolve();
    const until = performance.now() + SLOW_LAYOUT_MS;
    while (!stopped() && performance.now() < until) await sleep(10);
    if (stopped()) seen.stopped += 1;
  };
  const nextLayout = () => new Promise<void>((resolve) => reached.push(resolve));
  return { seen, nextLayout, fast: () => (env.hooks.beforeSync = undefined) };
}

/** The Documents a conversation held as the program started on the Send. */
function atRun(env: Env, conversationId: () => string) {
  const held: { documents: number[] | null } = { documents: null };
  env.hooks.beforeRunEnds = async () => {
    held.documents = await documentsIn(env, conversationId());
  };
  return held;
}

async function scopeTo(env: Env, mindId: string, folderIds: string[]) {
  const client = await connectToMind(env.core, mindId);
  setMindScope(client.doc, { folderIds, documentIds: [], tagIds: [] });
  await client.settled();
  client.doc.destroy();
}

async function started(env: Env, input: Parameters<Env["core"]["askInNote"]>[0]) {
  const start = await env.core.askInNote(input);
  if (start.kind !== "started") throw new Error(`Expected a started request, got ${start.kind}`);
  return { start, conversationId: start.conversationId };
}

describe("a removal stops the layout it would wait for (#4392)", { timeout: 120_000 }, () => {
  it.each([
    { held: "the layout lays out", deleted: 2, left: [0, 4] },
    { held: "only the copies on disk hold", deleted: 3, left: [0, 2, 4] },
  ])(
    "a Document $held, deleted while typing's layout is written, is gone within 2 s, and the next Send has the rest",
    async ({ deleted, left }) => {
      const env = await startTypedNote();
      const conversationId = await env.send("The first request.");
      expect(await documentsIn(env, conversationId)).toEqual([0, 1, 2, 3, 4, 5]);

      const slow = slowLayouts(env);
      const reached = slow.nextLayout();
      await env.scopeTo(env.folders[0] ?? "");
      const typing = env.core.typedInNote({
        mindId: env.mind.id,
        pairingId: env.pairing.id,
        conversationId,
      });
      await reached;

      const deletedAt = performance.now();
      await env.core.deleteDocument(env.library.documentIds[deleted] ?? "");
      await vi.waitFor(
        async () => expect(await documentsIn(env, conversationId)).not.toContain(deleted),
        {
          timeout: SLOW_LAYOUT_MS,
          interval: 10,
        },
      );
      expect(performance.now() - deletedAt).toBeLessThan(TAKEN_AWAY_WITHIN_MS);
      expect(slow.seen.stopped).toBe(1);
      slow.fast();
      await typing;

      const held = atRun(env, () => conversationId);
      const { start } = await started(env, {
        mindId: env.mind.id,
        conversationId,
        words: "Asked after the delete.",
      });
      expect((await ended(env.core, start, env.events)).state).toBe("landed");
      expect(held.documents).toEqual(left);
    },
  );

  it("a Send's layout waiting behind typing's: a Document deleted meanwhile is gone within 2 s, and the Send has the rest", async () => {
    const env = await startTypedNote();
    const conversationId = await env.send("The first request.");
    const slow = slowLayouts(env);
    const typed = slow.nextLayout();
    const typing = env.core.typedInNote({
      mindId: env.mind.id,
      pairingId: env.pairing.id,
      conversationId,
    });
    await typed;
    const held = atRun(env, () => conversationId);
    const { start } = await started(env, {
      mindId: env.mind.id,
      conversationId,
      words: "Sent while typing's layout runs.",
    });

    const deletedAt = performance.now();
    await env.core.deleteDocument(env.library.documentIds[2] ?? "");
    await vi.waitFor(async () => expect(await documentsIn(env, conversationId)).not.toContain(2), {
      timeout: SLOW_LAYOUT_MS,
      interval: 10,
    });
    expect(performance.now() - deletedAt).toBeLessThan(TAKEN_AWAY_WITHIN_MS);
    slow.fast();
    await typing;

    expect((await ended(env.core, start, env.events)).state).toBe("landed");
    expect(held.documents).toEqual([0, 1, 3, 4, 5]);
  });

  it("a Folder unshared during a first layout of many Documents: the Send starts with every file of the other", async () => {
    const env = await startConversationFilesCore();
    const DOCUMENTS = 200;
    const library = await buildSyntheticLibrary(
      env.core,
      env.dataDir,
      await createTempDataFolder(),
      DOCUMENTS,
      2,
      Array.from({ length: DOCUMENTS }, () => 2_048),
    );
    const [kept, unshared] = library.folderIds;
    if (!kept || !unshared) throw new Error("Expected two Folders");
    // Filed in the Folder kept, so the program still reaches the Note once the other goes.
    const mind = await env.core.createMind({ title: "Many Documents", folderId: kept });
    await scopeTo(env, mind.id, [kept, unshared]);
    const slow = slowLayouts(env);
    const reached = slow.nextLayout();
    let conversationId = "";
    const held = atRun(env, () => conversationId);
    const ask = await started(env, { mindId: mind.id, words: "Read everything." });
    conversationId = ask.conversationId;
    await reached;

    const unsharedAt = performance.now();
    const rerun = slow.nextLayout();
    await env.core.updateAgent(env.pairing.id, { folderIds: [kept] });
    await Promise.race([rerun, sleep(TAKEN_AWAY_WITHIN_MS)]);
    expect(slow.seen.stopped, "the layout was told to stop").toBe(1);
    expect(performance.now() - unsharedAt).toBeLessThan(TAKEN_AWAY_WITHIN_MS);
    slow.fast();

    expect((await ended(env.core, ask.start, env.events)).state).toBe("landed");
    const evens = Array.from({ length: DOCUMENTS / 2 }, (_, i) => i * 2);
    expect(held.documents).toEqual(evens);
    // The stopped layout read no text, and the one after it read each Document it kept once.
    expect(env.counts.reads).toBe(DOCUMENTS / 2);
  });

  it("a run of deletions during one Send's layout: each copy goes within 2 s, and the Send starts with every file left", async () => {
    const env = await startConversationFilesCore();
    const DOCUMENTS = 24;
    const library = await buildSyntheticLibrary(
      env.core,
      env.dataDir,
      await createTempDataFolder(),
      DOCUMENTS,
      2,
    );
    const [first] = library.folderIds;
    if (!first) throw new Error("Expected two Folders");
    const mind = await env.core.createMind({ title: "Emptied bit by bit" });
    const before = await started(env, { mindId: mind.id, words: "The first request." });
    expect((await ended(env.core, before.start, env.events)).state).toBe("landed");
    const { conversationId } = before;
    expect(await documentsIn(env, conversationId)).toHaveLength(DOCUMENTS);

    const slow = slowLayouts(env);
    await scopeTo(env, mind.id, [first]);
    const reached = slow.nextLayout();
    const held = atRun(env, () => conversationId);
    const ask = await started(env, { mindId: mind.id, conversationId, words: "Only the first." });
    await reached;

    const deleted = [0, 2, 4, 6, 8];
    for (const n of deleted) {
      const deletedAt = performance.now();
      await env.core.deleteDocument(library.documentIds[n] ?? "");
      await vi.waitFor(
        async () => expect(await documentsIn(env, conversationId)).not.toContain(n),
        {
          timeout: SLOW_LAYOUT_MS,
          interval: 10,
        },
      );
      expect(performance.now() - deletedAt).toBeLessThan(TAKEN_AWAY_WITHIN_MS);
      await sleep(150);
    }
    expect(slow.seen.stopped).toBeGreaterThanOrEqual(1);

    expect((await ended(env.core, ask.start, env.events)).state).toBe("landed");
    const left = Array.from({ length: DOCUMENTS / 2 }, (_, i) => i * 2).filter(
      (n) => !deleted.includes(n),
    );
    expect(held.documents).toEqual(left);
  });
});
