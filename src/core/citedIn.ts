/**
 * Which Notes cite each Document (#345): for each Note, the Documents its Citations name and the
 * first top-level Block that cites each. Kept in memory, from what the Notes hold, so it needs
 * nothing stored: read in the background after the core starts, a slice at a time, and again for
 * a Note once the Note index has read it again after a change (`../mindIndex`), so typing never
 * waits on it. A Note in Recently deleted keeps its entry for when it is restored; the window
 * counts only the Notes it lists.
 */
import * as Y from "yjs";
import { eachCitation } from "./answers/citedVersions";
import { BLOCK_ID_ATTRIBUTE, type CitedDocument, type NoteCitations } from "./api";
import type { MindContent } from "./mindContent";
import type { Database } from "./storage";

/** How long the background read takes before it lets the core answer requests again. */
const SLICE_MS = 10;

/** Each Document a Note's Blocks cite, with the first top-level Block that cites it. */
export function citedPlaces(blocks: Y.XmlFragment): CitedDocument[] {
  const first = new Map<string, string>();
  for (const block of blocks.toArray()) {
    if (!(block instanceof Y.XmlElement)) continue;
    const blockId = block.getAttribute(BLOCK_ID_ATTRIBUTE);
    if (typeof blockId !== "string") continue;
    const cite = ({ documentId }: { documentId?: unknown }) => {
      if (typeof documentId === "string" && !first.has(documentId)) first.set(documentId, blockId);
    };
    eachCitation(block, cite, { charts: true });
  }
  return [...first].map(([documentId, blockId]) => ({ documentId, blockId }));
}

const samePlaces = (a: readonly CitedDocument[], b: readonly CitedDocument[]) =>
  a.length === b.length &&
  a.every((each, at) => each.documentId === b[at]?.documentId && each.blockId === b[at]?.blockId);

/** `changed` gets the Notes whose cited Documents changed, as they are now. */
export function createCitedIn(
  db: Database,
  content: Pick<MindContent, "peek" | "peekDeleted">,
  changed: (notes: NoteCitations[]) => void,
) {
  const byNote = new Map<string, CitedDocument[]>();
  let seen: Set<string> | null = new Set();
  let unread: string[] | null = null;
  let walking: ReturnType<typeof setTimeout> | undefined;
  let closed = false;

  const placesOf = (mindId: string, deleted: boolean): CitedDocument[] | null => {
    try {
      return deleted ? content.peekDeleted(mindId, citedPlaces) : content.peek(mindId, citedPlaces);
    } catch (error) {
      console.error(`Note ${mindId}: reading the Documents it cites failed`, error);
      return null;
    }
  };

  /** Reads a Note again; the Note as it is now, if what it cites changed. */
  const readNote = (mindId: string, deleted: boolean): NoteCitations | null => {
    const cited = placesOf(mindId, deleted);
    if (cited === null || samePlaces(byNote.get(mindId) ?? [], cited)) return null;
    if (cited.length === 0) byNote.delete(mindId);
    else byNote.set(mindId, cited);
    return { mindId, cited };
  };

  const readOne = (mindId: string): NoteCitations | null => {
    seen?.add(mindId);
    const row = db.get<{ deleted: number }>(
      "SELECT deleted_at IS NOT NULL AS deleted FROM minds WHERE id = ? AND purged_at IS NULL",
      [mindId],
    );
    return row
      ? readNote(mindId, row.deleted === 1)
      : byNote.delete(mindId)
        ? { mindId, cited: [] }
        : null;
  };

  const walk = () => {
    walking = undefined;
    if (closed) return;
    unread ??= db
      .all<{ id: string }>(
        `SELECT id FROM minds
         WHERE purged_at IS NULL
         ORDER BY deleted_at IS NOT NULL, updated_at DESC`,
      )
      .map((row) => row.id);
    const read: NoteCitations[] = [];
    const until = performance.now() + SLICE_MS;
    do {
      const next = unread.shift();
      if (next === undefined || seen?.has(next)) continue;
      const note = readOne(next);
      if (note) read.push(note);
    } while (unread.length > 0 && performance.now() < until);
    if (read.length > 0) changed(read);
    if (unread.length > 0) {
      walking = setTimeout(walk, 0);
      walking.unref?.();
    } else {
      seen = null;
    }
  };

  return {
    /** Starts the background read, off the start-up path. */
    start(): void {
      walking = setTimeout(walk, 0);
      walking.unref?.();
    },

    /** A Note was read again after a change, or restored. */
    read(mindId: string): void {
      if (closed) return;
      const note = readOne(mindId);
      if (note) changed([note]);
    },

    /** Drops Notes deleted permanently from Recently deleted. */
    forget(mindIds: readonly string[]): void {
      if (closed) return;
      const gone: NoteCitations[] = [];
      for (const mindId of mindIds) {
        seen?.add(mindId);
        if (byNote.delete(mindId)) gone.push({ mindId, cited: [] });
      }
      if (gone.length > 0) changed(gone);
    },

    /** See `CoreApi.listCitedIn`: the Notes read so far; the rest come as they are read. */
    list(): NoteCitations[] {
      return [...byNote].map(([mindId, cited]) => ({ mindId, cited }));
    },

    close(): void {
      clearTimeout(walking);
      seen = null;
      closed = true;
    },
  };
}
