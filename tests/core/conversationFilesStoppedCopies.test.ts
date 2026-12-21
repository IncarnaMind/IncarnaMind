/**
 * A layout a removal stops mid-write may already have written a copy of what was taken away, a
 * copy the copies last published don't list (#4392). It is deleted where the write stops, so it is
 * gone within 2 s of the change however long the layout run after it takes.
 */

import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { setMindScope } from "../../src/shared/mindScope";
import { ended, startConversationFilesCore } from "../helpers/conversationFilesCore";
import { buildSyntheticLibrary } from "../helpers/conversationFilesScale";
import { filesUnder } from "../helpers/conversationFilesWorld";
import { createTempDataFolder } from "../helpers/core";
import { connectToMind } from "../helpers/mindClient";
import { note, writeMind } from "../helpers/minds";

const TAKEN_AWAY_WITHIN_MS = 2_000;
/** Longer than a removal may wait: the layout run after the stopped one is held this long. */
const HELD_RERUN_MS = 5_000;
const DOCUMENTS = 40;
/** Each text read takes this long, so the watcher's pass comes while the layout still writes. */
const READ_MS = 100;
/** Written before the change: a whole batch of writes after the copy's own. */
const READS_AFTER = 9;
const NOTE_LINE = "The taken Note's own line.";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type Layout = "a first layout" | "a layout that adds Documents";
type Change = "deleted" | "moved out of reach" | "unshared";
type Copy = "Document" | "Note";

async function scopeTo(
  env: Awaited<ReturnType<typeof startConversationFilesCore>>,
  mindId: string,
  folderIds: string[],
) {
  const client = await connectToMind(env.core, mindId);
  setMindScope(client.doc, { folderIds, documentIds: [], tagIds: [] });
  await client.settled();
  client.doc.destroy();
}

async function writeNote(
  env: Awaited<ReturnType<typeof startConversationFilesCore>>,
  title: string,
  folderId: string,
  line: string,
) {
  const mind = await env.core.createMind({ title, folderId });
  const client = await connectToMind(env.core, mind.id);
  writeMind(client, [note(line)]);
  await client.settled();
  client.doc.destroy();
  return mind;
}

/** Notes are laid out after every Document: a Note's copy needs new ones written after it. */
async function setUp(copy: Copy) {
  const env = await startConversationFilesCore();
  const library = await buildSyntheticLibrary(
    env.core,
    env.dataDir,
    await createTempDataFolder(),
    DOCUMENTS,
    2,
  );
  const [taken, kept] = library.folderIds;
  if (!taken || !kept) throw new Error("Expected two Folders");
  const away = await env.core.createLibraryGroup({ name: "Away", description: "Not shared." });
  await env.core.updateAgent(env.pairing.id, { folderIds: [taken, kept] });
  const asking = await env.core.createMind({ title: "Asking", folderId: kept });
  const takenNote = await writeNote(env, "Taken Note", taken, NOTE_LINE);
  if (copy === "Note") {
    for (let n = 0; n < READS_AFTER + 1; n += 1) {
      await writeNote(env, `Then Note ${n}`, taken, `Then Note ${n}'s line.`);
    }
  }
  const documentId = library.documentIds[0] ?? "";
  return { env, library, taken, kept, away: away.id, asking, takenNote, documentId };
}

describe("a stopped layout's copy of what was taken away (#4392)", { timeout: 120_000 }, () => {
  const cases: [Layout, Change, Copy][] = [];
  for (const layout of ["a first layout", "a layout that adds Documents"] as const) {
    for (const change of ["deleted", "moved out of reach", "unshared"] as const) {
      for (const copy of ["Document", "Note"] as const) cases.push([layout, change, copy]);
    }
  }

  it.each(cases)(
    "%s, %s, a %s copy written before it stopped: gone within 2 s with the run after it held",
    async (layout, change, copy) => {
      const world = await setUp(copy);
      const { env, asking } = world;
      let conversationId = "";
      if (layout === "a layout that adds Documents") {
        await scopeTo(env, asking.id, [world.kept]);
        const first = await env.core.askInNote({ mindId: asking.id, words: "Only one Folder." });
        if (first.kind !== "started") throw new Error(`Expected a start, got ${first.kind}`);
        expect((await ended(env.core, first, env.events)).state).toBe("landed");
        conversationId = first.conversationId;
      }
      await scopeTo(env, asking.id, [world.taken, world.kept]);

      const copyName = copy === "Document" ? "Report-0" : "Taken Note";
      const holds = async () => {
        const folder = join(env.conversationsDir, conversationId);
        const text = [...(await filesUnder(folder, folder)).entries()]
          .filter(([rel]) => !rel.endsWith("INDEX.txt"))
          .map(([, each]) => each)
          .join("\n");
        return copy === "Document"
          ? text.includes("Document 0, line 1:")
          : text.includes(NOTE_LINE);
      };
      const takeAway = async () => {
        if (change === "unshared") {
          await env.core.updateAgent(env.pairing.id, { folderIds: [world.kept] });
        } else if (change === "deleted") {
          if (copy === "Document") await env.core.deleteDocument(world.documentId);
          else await env.core.deleteMind(world.takenNote.id);
        } else {
          await env.core.moveToFolder({
            ...(copy === "Document"
              ? { documentIds: [world.documentId] }
              : { mindIds: [world.takenNote.id] }),
            folderId: world.away,
          });
        }
      };

      let readAt = -1;
      let reads = 0;
      let changedAt = 0;
      let changed: Promise<void> | null = null;
      env.hooks.onRead = (relPath) => {
        reads += 1;
        if (readAt < 0 && relPath.includes(copyName)) readAt = reads;
        if (changed || readAt < 0 || reads < readAt + READS_AFTER) {
          const until = performance.now() + READ_MS;
          while (performance.now() < until) {}
          return;
        }
        changedAt = performance.now();
        changed = takeAway();
      };
      const seen = { stopped: 0 };
      let release = () => {};
      env.hooks.beforeSync = async (_key, _index, stopped) => {
        if (!changed) return;
        const held = new Promise<void>((resolve) => {
          release = resolve;
        });
        await Promise.race([held, sleep(HELD_RERUN_MS)]);
        if (stopped()) seen.stopped += 1;
      };

      const start = await env.core.askInNote({
        mindId: asking.id,
        ...(conversationId !== "" && { conversationId }),
        words: "Everything shared.",
      });
      if (start.kind !== "started") throw new Error(`Expected a start, got ${start.kind}`);
      conversationId = start.conversationId;
      await vi.waitFor(() => expect(changed, "the change was made mid-write").not.toBeNull(), {
        timeout: 30_000,
      });
      await changed;

      await vi.waitFor(async () => expect(await holds()).toBe(false), {
        timeout: HELD_RERUN_MS,
        interval: 10,
      });
      expect(performance.now() - changedAt).toBeLessThan(TAKEN_AWAY_WITHIN_MS);

      env.hooks.onRead = undefined;
      release();
      expect((await ended(env.core, start, env.events)).state).toBe("landed");
      expect(await holds()).toBe(false);
    },
  );
});
