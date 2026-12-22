import type * as Y from "yjs";
import { holdsNothingAtAll } from "../shared/madeMind";
import { fingerprintOfBlocks } from "../shared/mindState";
import { isRecord } from "../shared/record";
import { CONTENT_SCHEMA_VERSION_KEY, MIND_CONTENT_FIELD, MIND_SETTINGS_FIELD } from "./api";
import { parseWindowId } from "./layout";
import { parseIds } from "./minds";
import { noteUsedInStore } from "./noteUsedInStore";
import type { Database } from "./storage";

/** The parts of the core it reads and changes, passed as the core has them. */
export interface LeftEmptyParts {
  db: Database;
  /** Reads the Note's Blocks, as `MindContent.peek` does; throws for one deleted. */
  content: { peek<T>(mindId: string, look: (blocks: Y.XmlFragment) => T): T };
  minds: { discard(mindId: string, at: string): void; discardedIds(): string[] };
  /** Whether a tab in any window shows it. */
  layouts: { shows(mindId: string): boolean };
  recentlyDeleted: { restore(refs: unknown): unknown; deletePermanently(refs: unknown): unknown };
  /** Deletes a Note into Recently deleted, as Delete does. */
  removeMind(mindId: string, at: string, clearFiles: boolean): unknown;
  /** Keeps the redline Notes still as they were made, for a start after the app stopped without quitting. */
  unchanged: { read(): unknown; write(notes: Record<string, WatchedNote>): void };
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

export interface WatchedNote {
  folderId: string | null;
  outside: string;
  /** Set for a redline Note discarded if closed without any change (#1259, #1337). */
  unchanged?: {
    title: string;
    fingerprint: string;
    ignoreInitialWordPackage: boolean;
  };
}

const isWatched = (value: unknown): value is WatchedNote =>
  isRecord(value) &&
  typeof value.outside === "string" &&
  isRecord(value.unchanged) &&
  typeof value.unchanged.title === "string" &&
  typeof value.unchanged.fingerprint === "string";

/**
 * Notes made by New note that are still as they were made when their last tab closes: discarded,
 * never listed again and purged at the next start, as an empty tab goes (#1337). Anything that
 * might be worth keeping keeps one: what is checked is in `leftEmpty`. `conversations` says which
 * Notes a program is writing a draft into now, and which have a mode or model chosen in their box.
 */
export function createLeftEmptyNotes(
  parts: LeftEmptyParts,
  conversations: () => {
    noteDrafts(): readonly { mindId: string }[];
    choiceWaits(mindId: string): boolean;
  },
) {
  /** Notes watched this session, with their Folder and what they held outside their Blocks then. */
  const made = new Map<string, WatchedNote>();
  /** Those discarded this session, as `made` had them, until reopening a tab brings one back. */
  const discarded = new Map<string, WatchedNote>();
  /** By window, the Notes whose box holds words or a choice for the next Question. */
  const inUse = new Map<string, ReadonlySet<string>>();

  const held = (mindId: string) => [...inUse.values()].some((ids) => ids.has(mindId));

  const keepUnchanged = () => {
    const notes = [...made].filter(([mindId, as]) => as.unchanged && !held(mindId));
    parts.unchanged.write(Object.fromEntries(notes));
  };

  const bringBack = (mindId: string, as: WatchedNote) => {
    parts.recentlyDeleted.restore([{ kind: "mind", id: mindId }]);
    discarded.delete(mindId);
    made.set(mindId, as);
    if (as.unchanged) keepUnchanged();
  };

  const leftEmpty = (mindId: string): boolean => {
    const as = made.get(mindId);
    const row = parts.db.get<{ title: string; auto_title: string; folder_id: string | null }>(
      "SELECT title, auto_title, folder_id FROM minds WHERE id = ? AND deleted_at IS NULL",
      [mindId],
    );
    if (!as || !row) return false;
    const { unchanged } = as;
    const named = unchanged ? row.title !== unchanged.title : row.title + row.auto_title !== "";
    if (named || row.folder_id !== as.folderId) return false;
    if (held(mindId) || noteUsedInStore(parts.db, mindId, unchanged)) return false;
    if (conversations().choiceWaits(mindId)) return false;
    if (
      conversations()
        .noteDrafts()
        .some((draft) => draft.mindId === mindId)
    )
      return false;
    return parts.content.peek(
      mindId,
      (blocks) =>
        (unchanged
          ? fingerprintOfBlocks(blocks) === unchanged.fingerprint
          : holdsNothingAtAll(blocks)) && outsideBlocks(blocks) === as.outside,
    );
  };

  /** A Note no tab shows any more: discarded if left empty; kept for good otherwise. */
  const settle = (mindId: string, anyway: boolean) => {
    const as = made.get(mindId);
    if (!as || (!anyway && parts.layouts.shows(mindId))) return;
    const discard = leftEmpty(mindId);
    made.delete(mindId);
    if (as.unchanged) keepUnchanged();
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

    /** Watches a redline Note so closing its tab without any change discards it (#1259, #1337). */
    watchUnchanged(
      mindId: string,
      options: { title: string; folderId: string | null; ignoreInitialWordPackage: boolean },
    ): void {
      const snap = parts.content.peek(mindId, (blocks) => ({
        outside: outsideBlocks(blocks),
        fingerprint: fingerprintOfBlocks(blocks),
      }));
      made.set(mindId, {
        folderId: options.folderId,
        outside: snap.outside,
        unchanged: {
          title: options.title,
          fingerprint: snap.fingerprint,
          ignoreInitialWordPackage: options.ignoreInitialWordPackage,
        },
      });
      keepUnchanged();
    },

    /**
     * Brings a Note discarded this session back for its reopened tab, whether it is left empty
     * asked again when that closes. False for any other Note.
     */
    reopen(mindId: string): boolean {
      const as = discarded.get(mindId);
      if (!as) return false;
      bringBack(mindId, as);
      return true;
    },

    /**
     * A change is about to reach the Note, applied in the same turn: one discarded this session
     * comes back, since a keystroke can arrive just after its tab closed or its window went, and
     * is judged again once the change is in. Returns `mindId`.
     */
    written(mindId: string): string {
      const as = discarded.get(mindId);
      if (!as) return mindId;
      bringBack(mindId, as);
      queueMicrotask(() => {
        try {
          settle(mindId, false);
        } catch (error) {
          // Kept, then.
          console.error("Judging a Note written after its tab closed failed.", error);
        }
      });
      return mindId;
    },

    /** The Notes whose box holds words or a choice for the next Question, in a window. */
    setInUse(windowId: unknown, mindIds: unknown): void {
      inUse.set(parseWindowId(windowId), new Set(parseIds(mindIds, "The Notes in use")));
      if ([...made.values()].some((as) => as.unchanged)) keepUnchanged();
    },

    /**
     * A window's tabs changed, from the Notes they showed `before` to those `after`, true where a
     * pinned tab showed it: a Note a pinned tab shows is kept for good, and one no tab shows now
     * is settled.
     */
    closed(before: ReadonlyMap<string, boolean>, after: ReadonlyMap<string, boolean>): void {
      for (const [mindId, pinned] of after) {
        if (pinned && made.get(mindId)?.unchanged) {
          made.delete(mindId);
          keepUnchanged();
        } else if (pinned) made.delete(mindId);
      }
      for (const mindId of before.keys()) if (!after.has(mindId)) settle(mindId, false);
    },

    /** A window closed: its Notes are settled with what its box held, which goes with it. */
    windowClosed(windowId: string, drop: () => void): void {
      drop();
      for (const mindId of [...made.keys()]) settle(mindId, false);
      inUse.delete(windowId);
    },

    /**
     * At start: a redline Note left as it was made when the app stopped goes, and those discarded
     * before are purged, as Delete permanently does.
     */
    purge(): void {
      try {
        const notes = parts.unchanged.read();
        if (isRecord(notes)) {
          for (const [mindId, as] of Object.entries(notes)) {
            if (isWatched(as)) made.set(mindId, as);
          }
          for (const mindId of [...made.keys()]) settle(mindId, true);
        }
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
