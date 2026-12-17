import type * as Y from "yjs";
import { holdsNothingAtAll } from "../shared/madeMind";
import { isRecord } from "../shared/record";
import { CONTENT_SCHEMA_VERSION_KEY, MIND_CONTENT_FIELD, MIND_SETTINGS_FIELD } from "./api";
import { parseWindowId } from "./layout";
import { parseIds } from "./minds";
import type { Database } from "./storage";

/** The parts of the core it reads and changes, passed as the core has them. */
export interface LeftEmptyParts {
  db: Database;
  /** Reads the Note's Blocks, as `MindContent.peek` does; throws for one deleted. */
  content: { peek<T>(mindId: string, look: (blocks: Y.XmlFragment) => T): T };
  minds: { discard(mindId: string, at: string): void; discardedIds(): string[] };
  /** Whether a tab in any window shows it; the Notes a window's tabs show, true where pinned. */
  layouts: {
    shows(mindId: string): boolean;
    notesIn(windowId: string): ReadonlyMap<string, boolean>;
  };
  recentlyDeleted: { restore(refs: unknown): unknown; deletePermanently(refs: unknown): unknown };
  /** Deletes a Note into Recently deleted, as Delete does. */
  removeMind(mindId: string, at: string, clearFiles: boolean): unknown;
  now(): string;
}

/** What a Note holds outside its Blocks: each top-level type's live entries, by their Yjs ids. */
function outsideBlocks(blocks: Y.XmlFragment): string {
  const doc = blocks.doc;
  if (!doc) return "";
  const entries: string[] = [];
  for (const [name, type] of doc.share) {
    if (name === MIND_CONTENT_FIELD) continue;
    for (const [key, item] of type._map) {
      if (item.deleted) continue;
      if (name === MIND_SETTINGS_FIELD && key === CONTENT_SCHEMA_VERSION_KEY) continue;
      entries.push(`${name}.${key}@${item.id.client}:${item.id.clock}`);
    }
    for (let item = type._start; item !== null; item = item.right) {
      if (!item.deleted) entries.push(`${name}[]@${item.id.client}:${item.id.clock}`);
    }
  }
  return entries.sort().join("\n");
}

/**
 * Whatever the store keeps beside the Note's Yjs document that says it was used: a Checkpoint in
 * its History, a Meeting, a calendar event, a conversation with the User's own AI.
 */
function usedInStore(db: Database, mindId: string): boolean {
  return (
    db.get(
      `SELECT 1 AS one WHERE
         EXISTS (SELECT 1 FROM mind_checkpoints WHERE mind_id = ? AND deleted_at IS NULL)
         OR EXISTS (SELECT 1 FROM meetings WHERE mind_id = ?)
         OR EXISTS (SELECT 1 FROM calendar_event_notes WHERE mind_id = ?)
         OR EXISTS (SELECT 1 FROM own_ai_conversations WHERE mind_id = ? AND deleted_at IS NULL)`,
      [mindId, mindId, mindId, mindId],
    ) !== undefined
  );
}

/**
 * Notes made by New note that are still as they were made when their last tab closes: discarded,
 * never listed again and purged at the next start, as an empty tab goes (#1337). Anything that
 * might be worth keeping keeps one: what is checked is in `leftEmpty`. `drafting` lists the Notes
 * a program is writing a draft into now.
 */
export function createLeftEmptyNotes(
  parts: LeftEmptyParts,
  drafting: () => readonly { mindId: string }[],
) {
  /** Notes made by New note this session, with their Folder and what they held outside their Blocks then. */
  const made = new Map<string, { folderId: string | null; outside: string }>();
  /** Those discarded this session, as `made` had them, until reopening a tab brings one back. */
  const discarded = new Map<string, { folderId: string | null; outside: string }>();
  /** By window, the Notes whose box holds words or that wait on a request there. */
  const inUse = new Map<string, ReadonlySet<string>>();

  const held = (mindId: string) => [...inUse.values()].some((ids) => ids.has(mindId));

  const leftEmpty = (mindId: string): boolean => {
    const as = made.get(mindId);
    const row = parts.db.get<{ title: string; auto_title: string; folder_id: string | null }>(
      "SELECT title, auto_title, folder_id FROM minds WHERE id = ? AND deleted_at IS NULL",
      [mindId],
    );
    if (!as || !row) return false;
    if (row.title !== "" || row.auto_title !== "" || row.folder_id !== as.folderId) return false;
    if (held(mindId) || usedInStore(parts.db, mindId)) return false;
    if (drafting().some((draft) => draft.mindId === mindId)) return false;
    return parts.content.peek(
      mindId,
      (blocks) => holdsNothingAtAll(blocks) && outsideBlocks(blocks) === as.outside,
    );
  };

  /** A Note no tab shows any more: discarded if left empty; kept for good otherwise. */
  const settle = (mindId: string, anyway: boolean) => {
    const as = made.get(mindId);
    if (!as || (!anyway && parts.layouts.shows(mindId))) return;
    const discard = leftEmpty(mindId);
    made.delete(mindId);
    if (!discard) return;
    const at = parts.now();
    parts.db.transaction(() => {
      parts.removeMind(mindId, at, false);
      parts.minds.discard(mindId, at);
    });
    discarded.set(mindId, as);
  };

  return {
    /** Makes a Note as `make` does: watched if `input` says New note made it. */
    made<T extends { id: string; folderId: string | null }>(input: unknown, make: () => T): T {
      const mind = make();
      if (isRecord(input) && input.discardIfLeftEmpty === true) {
        const outside = parts.content.peek(mind.id, outsideBlocks);
        made.set(mind.id, { folderId: mind.folderId, outside });
      }
      return mind;
    },

    /**
     * Brings a Note discarded this session back for its reopened tab, whether it is left empty
     * asked again when that closes. False for any other Note.
     */
    reopen(mindId: string): boolean {
      const as = discarded.get(mindId);
      if (!as) return false;
      parts.recentlyDeleted.restore([{ kind: "mind", id: mindId }]);
      discarded.delete(mindId);
      made.set(mindId, as);
      return true;
    },

    /** The Notes whose box holds words, or that wait on a request, in a window. */
    setInUse(windowId: unknown, mindIds: unknown): void {
      inUse.set(parseWindowId(windowId), new Set(parseIds(mindIds, "The Notes in use")));
    },

    /**
     * Changes a window's tabs: a Note no tab shows afterwards is settled, kept for good if a
     * pinned tab showed it.
     */
    changing<T>(windowId: unknown, change: () => T): T {
      const id = parseWindowId(windowId);
      const before = parts.layouts.notesIn(id);
      const result = change();
      const after = parts.layouts.notesIn(id);
      for (const [mindId, pinned] of before) {
        if (after.has(mindId)) continue;
        if (pinned) made.delete(mindId);
        else settle(mindId, false);
      }
      return result;
    },

    /** A window closed: its Notes are settled with what its box held, which goes with it. */
    windowClosed(windowId: string, drop: () => void): void {
      drop();
      for (const mindId of [...made.keys()]) settle(mindId, false);
      inUse.delete(windowId);
    },

    /** At start: those discarded before are purged, as Delete permanently does. */
    purge(): void {
      try {
        const ids = parts.minds.discardedIds();
        if (ids.length > 0) {
          parts.recentlyDeleted.deletePermanently(ids.map((id) => ({ kind: "mind", id })));
        }
      } catch (error) {
        // The app still opens; they stay out of sight and go at the next start.
        console.error("Purging Notes discarded when their tabs closed failed.", error);
      }
    },

    /** The app quits: every Note made by New note is settled, as if its tab closed. */
    quitting(): void {
      try {
        for (const mindId of [...made.keys()]) settle(mindId, true);
      } catch (error) {
        // Kept, then: the app still quits.
        console.error("Discarding Notes left empty at quit failed.", error);
      }
    },
  };
}

export type LeftEmptyNotes = ReturnType<typeof createLeftEmptyNotes>;
