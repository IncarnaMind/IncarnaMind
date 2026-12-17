import { rm } from "node:fs/promises";
import type { ConversationFileSyncItem } from "../core/agents/conversationFilesAdapter";
import { type ManifestEntry, writeOwnerFile } from "./conversationFilesIo";
import { WriteStopped } from "./conversationFilesWritePieces";

/**
 * The text a file is to be written with, a Document's copy larger than one part read a part at a
 * time (#4392), and whether that read went over several turns; null when none is to be written.
 * A copy whose Document went while it was read is removed, so no copy of it from before stays; one
 * whose reading was stopped is left as it was, for the removal that stopped it.
 */
export async function textToWrite(
  entry: { readonly item: ConversationFileSyncItem; readonly absPath: string },
  write: { readonly maybeYield: () => Promise<void>; readonly isStale: () => boolean },
): Promise<{ readonly text: string | null; readonly overTurns: boolean }> {
  if (!entry.item.readContentInPages) return { text: entry.item.readContent(), overTurns: false };
  let overTurns = false;
  const text = await entry.item.readContentInPages({
    yieldNow: () => {
      overTurns = true;
      return write.maybeYield();
    },
    stopped: write.isStale,
  });
  if (write.isStale()) return { text: null, overTurns };
  if (text === undefined) return { text: entry.item.readContent(), overTurns };
  if (text === null) await rm(entry.absPath, { force: true });
  return { text, overTurns };
}

/**
 * The copies of a batch the program may still read. Read over several turns, any of them may have
 * left reach meanwhile, before the removal stops this write (#4392); those are removed, so no copy
 * of them from before stays. Asked only then: the reach is one query, too much for each batch of
 * 2,000 small Documents.
 */
export async function stillReadable<
  T extends { readonly absPath: string; readonly relPath: string },
>(
  batch: readonly T[],
  overTurns: boolean,
  readable: (() => (relPath: string) => boolean) | undefined,
): Promise<readonly T[]> {
  if (!overTurns || !readable) return batch;
  const can = readable();
  const gone = batch.filter((each) => !can(each.relPath));
  await Promise.all(gone.map((each) => rm(each.absPath, { force: true })));
  return gone.length === 0 ? batch : batch.filter((each) => can(each.relPath));
}

/** The texts of a write batch, read in turn, of the copies still readable; null once stopped. */
export async function batchToWrite(
  batch: readonly {
    readonly item: ConversationFileSyncItem;
    readonly normRel: string;
    readonly absPath: string;
  }[],
  write: {
    readonly maybeYield: () => Promise<void>;
    readonly isStale: () => boolean;
    readonly readable?: () => (relPath: string) => boolean;
  },
) {
  const prepared: {
    readonly normRel: string;
    readonly relPath: string;
    readonly absPath: string;
    readonly contentKey: string;
    readonly text: string;
  }[] = [];
  let overTurns = false;
  for (const entry of batch) {
    await write.maybeYield();
    if (write.isStale()) return null;
    const read = await textToWrite(entry, write);
    overTurns ||= read.overTurns;
    if (write.isStale()) return null;
    if (read.text === null) continue;
    prepared.push({
      normRel: entry.normRel,
      relPath: entry.item.relPath,
      absPath: entry.absPath,
      contentKey: entry.item.contentKey,
      text: read.text,
    });
  }
  return stillReadable(prepared, overTurns, write.readable);
}

/**
 * Writes a copy, a large one a piece at a time; null when the write was stopped between two pieces
 * (#4392). The part written then is removed: no copy is left cut short.
 */
export async function writeCopy(
  entry: { readonly absPath: string; readonly text: string; readonly contentKey: string },
  write: { readonly maybeYield: () => Promise<void>; readonly isStale: () => boolean },
): Promise<ManifestEntry | null> {
  try {
    return await writeOwnerFile(entry.absPath, entry.text, entry.contentKey, {
      between: write.maybeYield,
      stopped: write.isStale,
    });
  } catch (error) {
    if (!(error instanceof WriteStopped)) throw error;
    await rm(entry.absPath, { force: true });
    return null;
  }
}
