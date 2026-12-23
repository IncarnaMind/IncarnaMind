import { randomUUID } from "node:crypto";
import * as Y from "yjs";
import {
  CONTENT_SCHEMA_VERSION,
  CONTENT_SCHEMA_VERSION_KEY,
  type EditCause,
  MIND_COMMENTS_FIELD,
  MIND_CONTENT_FIELD,
  MIND_SETTINGS_FIELD,
} from "./api";
import { InvalidInputError, MindReadOnlyError } from "./errors";
import { readContentVersion } from "./mindAccess";
import type { Database } from "./storage";
import {
  COMPACT_AFTER_UPDATES,
  createYjsUpdateStore,
  docFromUpdates,
  docFromUpdatesAsync,
} from "./storage/yjsUpdates";

export { COMPACT_AFTER_UPDATES };

/** The origin of the core's own changes to a Mind's document. */
const CORE_ORIGIN = Symbol("the core");

/** What is stored for a Mind doesn't decode as a Yjs document. */
export class MindDamagedError extends Error {
  constructor(
    readonly mindId: string,
    cause: unknown,
  ) {
    super(`Mind ${mindId}'s stored document can't be read.`, { cause });
    this.name = "MindDamagedError";
  }
}

export type MindContent = ReturnType<typeof createMindContent>;

/**
 * A table's element name as a stored row writes it: rows are v1 updates, which write each
 * element's name as its length and then its letters. A row without these bytes holds no table;
 * one with them may, or may hold them in its words or attributes.
 */
const TABLE_NAME = new Uint8Array([5, ...new TextEncoder().encode("table")]);

function holdsBytes(bytes: Uint8Array, part: Uint8Array): boolean {
  const [first = 0] = part;
  for (let at = bytes.indexOf(first); at !== -1; at = bytes.indexOf(first, at + 1)) {
    if (part.every((byte, each) => bytes[at + each] === byte)) return true;
  }
  return false;
}

/** The content schema version recorded in a Mind's document; a Mind that records none is version 1. */
export const contentVersionOf = (doc: Y.Doc): number =>
  readContentVersion(doc.getMap(MIND_SETTINGS_FIELD).get(CONTENT_SCHEMA_VERSION_KEY));

/** Records that this version wrote the document. Call it inside the transaction that changes it. */
function stampContentVersion(doc: Y.Doc): void {
  const settings = doc.getMap(MIND_SETTINGS_FIELD);
  const recorded = settings.get(CONTENT_SCHEMA_VERSION_KEY);
  // Never lowered: a document that records a newer version keeps it. Absent or malformed reads as 1.
  if (
    recorded !== readContentVersion(recorded) ||
    readContentVersion(recorded) < CONTENT_SCHEMA_VERSION
  ) {
    settings.set(CONTENT_SCHEMA_VERSION_KEY, CONTENT_SCHEMA_VERSION);
  }
}

interface LoadedMind {
  doc: Y.Doc;
  /** Rows stored for this Mind, a compacted one included. */
  storedRows: number;
  /** Updates the document emitted that aren't reported and stored yet. */
  outbox: { update: Uint8Array; cause: EditCause | undefined }[];
  /** Whether the document holds just what is stored: no change it made waits to be stored. */
  stored: boolean;
  cause: EditCause | undefined;
  unsaved: Unsaved | null;
  /**
   * When the Mind was deleted, while changes to it wait (#1202): they stay until it is deleted
   * for good, and are stored deleted with it, so Restore brings them back.
   */
  deletedAt: string | null;
  /** Whole-doc state bytes while no update has been emitted since load/compact/encode (#3943). */
  cachedState: Uint8Array | null;
}

/** A Mind's changes storage refused (#1119): kept in memory as one update, and tried again. */
interface Unsaved {
  update: Uint8Array;
  /** How many changes it holds. */
  count: number;
  failure: unknown;
  /** How many tries in a row have failed. */
  tries: number;
  timer: ReturnType<typeof setTimeout> | null;
}

/** What the core hears of changes that couldn't be stored. */
export interface MindContentOptions {
  /** Runs inside the content write's transaction; an error rolls the write back. */
  persisted?(mindId: string): void;
  /**
   * The Mind's stored rows, which held what its document holds, were replaced by one row holding
   * the same (`storedKey` `before`, now `after`), inside that write's transaction.
   */
  compacted?(mindId: string, keys: { before: string; after: string }): void;
  /**
   * Brings a Note's content up to date as it is loaded, for an upgrade the User didn't make (#2996):
   * true when it changed anything. The change is stored, but not reported as an edit.
   */
  upgrade?(blocks: Y.XmlFragment): boolean;
  /**
   * `upgrade` is storing the Mind, `before` it and `after`; runs inside that write's transaction,
   * and an error rolls the write back.
   */
  upgraded?(mindId: string, before: Y.Doc, after: Y.Doc): void;
  /** Some of the Mind's changes couldn't be stored, or (null) all of them are now. */
  unsaved?(
    mindId: string,
    state: { count: number; failure: unknown; deleted: boolean } | null,
  ): void;
}

/** How long to wait before storing again after each failed try; the last repeats. */
const RETRY_MS = [1_000, 2_000, 5_000, 10_000, 30_000];

/** Whether an update starts past what the document has of one of its clients: it builds on a change the document never got. */
function missesEarlier(doc: Y.Doc, update: Uint8Array): boolean {
  const { from } = Y.parseUpdateMeta(update);
  const have = Y.decodeStateVector(Y.encodeStateVector(doc));
  return [...from].some(([client, clock]) => clock > (have.get(client) ?? 0));
}

export const hasPendingMindChanges = (doc: Y.Doc) =>
  doc.store.pendingStructs !== null || doc.store.pendingDs !== null;

/**
 * The authoritative Yjs document of each Mind being edited (ADR-0003).
 *
 * Every change to a document, whoever made it, is reported through `onChanged`
 * at once and stored as one row. A document is loaded on first use and stays in
 * memory until `close`, `remove` or `closeAll`. Callers check that the Mind exists.
 *
 * When storage refuses a write, the document keeps the change and every later
 * one builds on it (#1119): they wait, merged, are tried again with each change
 * and on a backoff, and `options.unsaved` hears of them until they are stored.
 */
export function createMindContent(
  db: Database,
  now: () => string,
  onChanged: (
    mindId: string,
    update: Uint8Array,
    cause: EditCause | undefined,
    upgrade: boolean,
  ) => void,
  options: MindContentOptions = {},
) {
  const loaded = new Map<string, LoadedMind>();
  const updates = createYjsUpdateStore({
    db,
    table: { table: "mind_updates", ownerColumn: "mind_id" },
    newId: randomUUID,
  });

  const insert = (
    mindId: string,
    data: Uint8Array,
    at: string,
    deletedAt: string | null = null,
  ): string => updates.append(mindId, data, at, deletedAt);

  const storedKeyOf = (mindId: string): string => updates.liveIds(mindId).join(",");

  /** Replaces the Mind's stored rows with one row holding the document's whole state. */
  const compact = (mindId: string, mind: LoadedMind) => {
    if (mind.storedRows <= 1 || mind.deletedAt !== null) return;
    const state = updates.fold(mindId, mind.doc, now(), (replace) => {
      const before = mind.stored && options.compacted ? storedKeyOf(mindId) : null;
      const after = replace();
      if (before !== null) options.compacted?.(mindId, { before, after });
    });
    mind.storedRows = 1;
    mind.cachedState = state;
  };

  const unload = (mindId: string) => {
    const mind = loaded.get(mindId);
    if (mind?.unsaved?.timer) clearTimeout(mind.unsaved.timer);
    mind?.doc.destroy();
    loaded.delete(mindId);
  };

  /** What is stored for the Mind, in order. A Mind waiting in Recently deleted has all its rows marked deleted. */
  const storedRows = (mindId: string, deleted: boolean) => updates.readRows(mindId, deleted);

  const yieldTurn = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

  const docOfAsync = (rows: readonly { data: Uint8Array }[]): Promise<Y.Doc> =>
    docFromUpdatesAsync(rows, yieldTurn);

  const docOf = docFromUpdates;

  /** A new document holding what is stored for the Mind, and how many rows that took. */
  const fromStorage = (mindId: string, deleted = false) => updates.load(mindId, { deleted });

  const peekStored = <T>(
    mindId: string,
    deleted: boolean,
    look: (blocks: Y.XmlFragment) => T,
  ): T => {
    const mind = loaded.get(mindId);
    if (mind) return look(mind.doc.getXmlFragment(MIND_CONTENT_FIELD));
    const { doc } = fromStorage(mindId, deleted);
    try {
      return look(doc.getXmlFragment(MIND_CONTENT_FIELD));
    } finally {
      doc.destroy();
    }
  };

  const adopt = (
    mindId: string,
    doc: Y.Doc,
    rows: number,
    singleRow: Uint8Array | null = null,
  ): LoadedMind => {
    const upgraded = upgradeLoaded(mindId, doc);
    const mind: LoadedMind = {
      doc,
      storedRows: rows + upgraded,
      outbox: [],
      stored: true,
      cause: undefined,
      unsaved: null,
      deletedAt: null,
      cachedState: upgraded === 0 ? singleRow : null,
    };
    // Listening only after loading, so the stored rows aren't stored again. The
    // listener must not throw: Yjs calls it while finishing a transaction.
    doc.on("update", (update: Uint8Array) => {
      mind.cachedState = null;
      mind.outbox.push({ update, cause: mind.cause });
      mind.stored = false;
    });
    loaded.set(mindId, mind);
    // A Mind a newer version wrote is left exactly as stored.
    if (contentVersionOf(doc) <= CONTENT_SCHEMA_VERSION) compact(mindId, mind);
    return mind;
  };

  const load = (mindId: string): LoadedMind => {
    const existing = loaded.get(mindId);
    if (existing) return existing;
    const { doc, rows, singleRow } = fromStorage(mindId);
    return adopt(mindId, doc, rows, singleRow);
  };

  /**
   * Upgrades a document just read from storage and stores the upgrade, unreported, so the Note
   * keeps its edited time, its place on Home and its versions. Returns how many rows that took.
   * A document a newer version wrote is left as stored.
   */
  const upgradeLoaded = (mindId: string, doc: Y.Doc): number => {
    const upgrade = options.upgrade;
    if (!upgrade || contentVersionOf(doc) > CONTENT_SCHEMA_VERSION) return 0;
    const updates: Uint8Array[] = [];
    const take = (update: Uint8Array) => updates.push(update);
    doc.on("update", take);
    try {
      doc.transact(() => {
        if (upgrade(doc.getXmlFragment(MIND_CONTENT_FIELD))) stampContentVersion(doc);
      }, CORE_ORIGIN);
    } finally {
      doc.off("update", take);
    }
    if (updates.length === 0) return 0;
    const at = now();
    db.transaction(() => {
      for (const update of updates) insert(mindId, update, at);
    });
    return updates.length;
  };

  /** Reports what the document emitted since the last flush, and hands it over to be stored. */
  const report = (mindId: string, mind: LoadedMind, upgrade = false) => {
    const updates = mind.outbox.splice(0);
    for (const { update, cause } of updates) {
      try {
        onChanged(mindId, update, cause, upgrade);
      } catch (error) {
        // What follows a change (its index, the Mind's title) mustn't keep it from being stored.
        console.error(`Mind ${mindId}: what follows a change failed`, error);
      }
    }
    return updates;
  };

  /** Reports what the document emitted since the last flush, and stores it. */
  const flush = (mindId: string, mind: LoadedMind) => {
    if (mind.outbox.length === 0) return;
    const updates = report(mindId, mind);
    store(
      mindId,
      mind,
      updates.map(({ update }) => update),
    );
  };

  /**
   * Stores `updates` after any still waiting, merged into one row with them. True once nothing
   * waits; on a failure all of them wait, and are tried again later.
   */
  const store = (mindId: string, mind: LoadedMind, updates: readonly Uint8Array[]): boolean => {
    const waiting = mind.unsaved;
    if (!waiting && updates.length === 0) return true;
    const rows = waiting ? [Y.mergeUpdates([waiting.update, ...updates])] : updates;
    try {
      const at = now();
      db.transaction(() => {
        for (const row of rows) insert(mindId, row, at, mind.deletedAt);
        // What the rows hold is every change the document made, the waiting ones included.
        mind.stored = mind.outbox.length === 0;
        options.persisted?.(mindId);
      });
    } catch (failure) {
      mind.stored = false;
      if (waiting?.timer) clearTimeout(waiting.timer);
      const unsaved: Unsaved = {
        update: rows.length === 1 && rows[0] ? rows[0] : Y.mergeUpdates([...rows]),
        count: (waiting?.count ?? 0) + updates.length,
        failure,
        tries: (waiting?.tries ?? 0) + 1,
        timer: null,
      };
      mind.unsaved = unsaved;
      unsaved.timer = retryLater(mindId, mind, unsaved.tries);
      options.unsaved?.(mindId, {
        count: unsaved.count,
        failure,
        deleted: mind.deletedAt !== null,
      });
      return false;
    }
    mind.storedRows += rows.length;
    if (waiting) {
      if (waiting.timer) clearTimeout(waiting.timer);
      mind.unsaved = null;
      options.unsaved?.(mindId, null);
      // A deleted Mind stays in memory only while its changes wait.
      if (mind.deletedAt !== null) unload(mindId);
    }
    if (mind.storedRows >= COMPACT_AFTER_UPDATES) compact(mindId, mind);
    return true;
  };

  const retryLater = (mindId: string, mind: LoadedMind, tries: number) => {
    const timer = setTimeout(
      () => {
        if (loaded.get(mindId) !== mind || !mind.unsaved) return;
        mind.unsaved.timer = null;
        store(mindId, mind, []);
      },
      RETRY_MS[Math.min(tries, RETRY_MS.length) - 1],
    );
    // Waiting to store again never keeps the app from quitting: quitting tries once more.
    timer.unref?.();
    return timer;
  };

  /** Refuses a write to a Mind a newer version wrote: the editor's schema would delete what it doesn't know. */
  const requireWritable = (mind: LoadedMind) => {
    if (contentVersionOf(mind.doc) > CONTENT_SCHEMA_VERSION) {
      throw new MindReadOnlyError({ key: "error.mind.newerVersionEdit" });
    }
  };

  return {
    /** The Mind's whole document, encoded as one update. */
    state(mindId: string): Uint8Array {
      const mind = load(mindId);
      if (mind.cachedState === null) mind.cachedState = Y.encodeStateAsUpdate(mind.doc);
      return mind.cachedState;
    },

    stateVector(mindId: string): Uint8Array {
      return Y.encodeStateVector(load(mindId).doc);
    },

    /**
     * The content schema version the Mind was last written with. A Mind that
     * isn't loaded is read from what is stored and left unloaded, writing nothing.
     */
    contentVersion(mindId: string): number {
      const mind = loaded.get(mindId);
      if (mind) return contentVersionOf(mind.doc);
      const { doc } = fromStorage(mindId);
      try {
        return contentVersionOf(doc);
      } finally {
        doc.destroy();
      }
    },

    /**
     * Checks a Mind's access from its content version in one decode: a read-only Mind stays
     * unloaded and returns its stored bytes; an editable Mind is adopted into memory at once so
     * opening a Note does not decode storage twice (#3943).
     */
    prepareOpen<A extends string>(
      mindId: string,
      accessForVersion: (version: number) => A,
    ): { access: A; state?: Uint8Array } {
      const existing = loaded.get(mindId);
      if (existing) {
        const access = accessForVersion(contentVersionOf(existing.doc));
        return access === "edit"
          ? { access }
          : { access, state: Y.encodeStateAsUpdate(existing.doc) };
      }
      const { doc, rows, singleRow } = fromStorage(mindId);
      const access = accessForVersion(contentVersionOf(doc));
      if (access !== "edit") {
        try {
          return { access, state: singleRow ?? Y.encodeStateAsUpdate(doc) };
        } finally {
          doc.destroy();
        }
      }
      adopt(mindId, doc, rows, singleRow);
      return { access };
    },

    /**
     * The Mind's whole document as stored, for showing a Mind that may not be
     * written to: it is not kept in memory and nothing is rewritten.
     */
    storedState(mindId: string): Uint8Array {
      const mind = loaded.get(mindId);
      if (mind) return Y.encodeStateAsUpdate(mind.doc);
      const { doc } = fromStorage(mindId);
      try {
        return Y.encodeStateAsUpdate(doc);
      } finally {
        doc.destroy();
      }
    },

    /**
     * A key for what is stored for the Mind, which changes whenever its rows do, so a reading of
     * its content can be kept until then (#3822); null while its loaded document holds a change
     * not stored yet.
     */
    storedKey(mindId: string): string | null {
      if (loaded.get(mindId)?.stored === false) return null;
      return storedKeyOf(mindId);
    },

    /**
     * The Mind's state as stored when that takes no decoding: its loaded document's, or its one
     * row's. Null when it is stored in several rows.
     */
    storedStateUndecoded(mindId: string): Uint8Array | null {
      const mind = loaded.get(mindId);
      if (mind) return Y.encodeStateAsUpdate(mind.doc);
      const rows = storedRows(mindId, false);
      return rows.length === 1 && rows[0] ? Uint8Array.from(rows[0].data) : null;
    },

    /** Whether a stored row of the Mind holds `text`'s bytes, as in a name, its words or a mark's attributes. */
    storedHolds(mindId: string, text: string): boolean {
      const part = new TextEncoder().encode(text);
      return storedRows(mindId, false).some((row) => holdsBytes(row.data, part));
    },

    /**
     * Whether the loaded Mind's cached whole-doc bytes contain `text`, or null if no cached bytes
     * are available (fast byte check before walking a large Yjs document, #3943).
     */
    cachedStateHolds(mindId: string, text: string): boolean | null {
      const state = loaded.get(mindId)?.cachedState;
      if (!state) return null;
      return holdsBytes(state, new TextEncoder().encode(text));
    },

    /**
     * The Mind's one stored row when it isn't loaded and no table was ever written in it, so a
     * reader of its tables needn't decode it (#3822); null otherwise, or when that can't be told.
     */
    storedWithoutTables(mindId: string): Uint8Array | null {
      if (loaded.has(mindId)) return null;
      const rows = storedRows(mindId, false);
      const [row] = rows;
      if (rows.length !== 1 || !row || holdsBytes(row.data, TABLE_NAME)) return null;
      return Uint8Array.from(row.data);
    },

    /**
     * Reads a Mind's stored state, Blocks and settings in one decode, yielding between heavy
     * steps so a long Note never holds the main process past its frame budget (#3822). When the
     * Mind is loaded and `needsAsync` returns true, the read runs on an isolated copy decoded from
     * the captured state so concurrent edits or closing the Mind cannot disturb it across yields.
     */
    async inspectStored<T>(
      mindId: string,
      look: (snapshot: {
        state: Uint8Array;
        blocks: Y.XmlFragment;
        settings: Y.Map<unknown>;
        yieldTurn: () => Promise<void>;
      }) => Promise<T>,
      needsAsync?: (blocks: Y.XmlFragment) => boolean,
    ): Promise<T> {
      const mind = loaded.get(mindId);
      if (mind) {
        const t0 = performance.now();
        const state = Y.encodeStateAsUpdate(mind.doc);
        const blocks = mind.doc.getXmlFragment(MIND_CONTENT_FIELD);
        const settings = mind.doc.getMap(MIND_SETTINGS_FIELD);
        if (!needsAsync?.(blocks)) {
          const result = await look({ state, blocks, settings, yieldTurn });
          if (performance.now() - t0 >= 15) await yieldTurn();
          return result;
        }
        await yieldTurn();
        const isolated = await docOfAsync([{ data: state }]);
        try {
          await yieldTurn();
          return await look({
            state,
            blocks: isolated.getXmlFragment(MIND_CONTENT_FIELD),
            settings: isolated.getMap(MIND_SETTINGS_FIELD),
            yieldTurn,
          });
        } finally {
          isolated.destroy();
        }
      }
      const rows = storedRows(mindId, false);
      const totalBytes = rows.reduce((sum, row) => sum + row.data.byteLength, 0);
      if (totalBytes >= 100_000) await yieldTurn();
      const doc = await docOfAsync(rows);
      try {
        if (totalBytes >= 100_000) await yieldTurn();
        let state: Uint8Array;
        if (rows.length === 1 && rows[0]) {
          state = Uint8Array.from(rows[0].data);
        } else {
          const tEncode = performance.now();
          state = Y.encodeStateAsUpdate(doc);
          if (performance.now() - tEncode >= 15) await yieldTurn();
        }
        return await look({
          state,
          blocks: doc.getXmlFragment(MIND_CONTENT_FIELD),
          settings: doc.getMap(MIND_SETTINGS_FIELD),
          yieldTurn,
        });
      } finally {
        doc.destroy();
      }
    },

    /**
     * Reads only committed content (or the current storage transaction), excluding unsaved edits.
     * `look` must not change the document, nor keep it.
     */
    readPersisted<T>(mindId: string, look: (doc: Y.Doc) => T): T {
      const mind = loaded.get(mindId);
      if (mind?.stored) return look(mind.doc);
      const { doc } = fromStorage(mindId, mind?.deletedAt != null);
      try {
        return look(doc);
      } finally {
        doc.destroy();
      }
    },

    apply(mindId: string, update: unknown, cause?: EditCause): void {
      if (!(update instanceof Uint8Array) || update.byteLength === 0) {
        throw new InvalidInputError("A Note update must be a non-empty Uint8Array.");
      }
      const mind = load(mindId);
      requireWritable(mind);
      let failure: unknown;
      let missed = false;
      const heldBack = hasPendingMindChanges(mind.doc);
      mind.cause = cause;
      try {
        missed = missesEarlier(mind.doc, update);
        // An editor writes a Note's Blocks again in more than one update while it opens one the
        // assistant wrote: the delete and the insert may not prune the records its figures name
        // (#2378).
        mind.doc.transact(() => {
          Y.applyUpdate(mind.doc, update);
          stampContentVersion(mind.doc);
        }, CORE_ORIGIN);
      } catch (error) {
        failure = error;
      } finally {
        mind.cause = undefined;
      }
      // Whatever Yjs took in is in the document now, so it is stored even if the rest was malformed.
      flush(mindId, mind);
      if (failure !== undefined) {
        throw new InvalidInputError("That isn't a valid Yjs update.", { cause: failure });
      }
      // Yjs holds back a change that builds on one it never got; acknowledging it would lose it.
      if (missed || (!heldBack && hasPendingMindChanges(mind.doc))) {
        throw new InvalidInputError({ key: "error.mind.missedChange" });
      }
    },

    /**
     * Reads the Mind's Blocks. `look` must not change them, nor keep them: the
     * document can be dropped from memory, and loaded again, between calls.
     */
    read<T>(mindId: string, look: (blocks: Y.XmlFragment) => T): T {
      return look(load(mindId).doc.getXmlFragment(MIND_CONTENT_FIELD));
    },

    /**
     * Reads the Mind's Blocks as `read` does, but a Mind that isn't loaded is
     * read from what is stored and left unloaded, writing nothing.
     */
    peek<T>(mindId: string, look: (blocks: Y.XmlFragment) => T): T {
      return peekStored(mindId, false, look);
    },

    /** As `peek`, for a Mind waiting in Recently deleted: its Blocks as they come back on restore. */
    peekDeleted<T>(mindId: string, look: (blocks: Y.XmlFragment) => T): T {
      return peekStored(mindId, true, look);
    },

    /**
     * Changes the Mind's Blocks in one Yjs transaction (the core's own edits,
     * e.g. writing an Answer), then stores and reports the change like any
     * client's. `change` must not keep the Blocks, as for `read`, except for
     * `createAskedChanges`'s explicit live-document Undo handle, which is
     * released on a later edit, close or document destruction.
     */
    edit<T>(
      mindId: string,
      change: (blocks: Y.XmlFragment) => T,
      origin: unknown = CORE_ORIGIN,
      cause?: EditCause,
    ): T {
      const mind = load(mindId);
      requireWritable(mind);
      let result: T | undefined;
      mind.cause = cause;
      try {
        mind.doc.transact(() => {
          result = change(mind.doc.getXmlFragment(MIND_CONTENT_FIELD));
          stampContentVersion(mind.doc);
        }, origin);
      } finally {
        mind.cause = undefined;
        flush(mindId, mind);
      }
      return result as T;
    },

    /**
     * As `edit`, for an upgrade the User didn't make (#5003): reported as one, so the Note keeps
     * when they last edited it. Stored before the document changes, together with what
     * `options.upgraded` writes: when either is refused it throws, and nothing has changed.
     */
    upgrade<T>(mindId: string, change: (blocks: Y.XmlFragment) => T): T {
      const mind = load(mindId);
      requireWritable(mind);
      flush(mindId, mind);
      if (mind.unsaved) throw new Error(`Mind ${mindId} has changes that aren't stored yet.`);
      const after = docOf([{ data: Y.encodeStateAsUpdate(mind.doc) }]);
      try {
        const updates: Uint8Array[] = [];
        after.on("update", (update: Uint8Array) => updates.push(update));
        const result = after.transact(() => {
          const changed = change(after.getXmlFragment(MIND_CONTENT_FIELD));
          stampContentVersion(after);
          return changed;
        }, CORE_ORIGIN);
        if (updates.length === 0) return result;
        const at = now();
        db.transaction(() => {
          for (const update of updates) insert(mindId, update, at);
          options.upgraded?.(mindId, mind.doc, after);
        });
        for (const update of updates) Y.applyUpdate(mind.doc, update, CORE_ORIGIN);
        report(mindId, mind, true);
        mind.stored = true;
        mind.storedRows += updates.length;
        return result;
      } finally {
        after.destroy();
      }
    },

    /**
     * Reads the Mind's own choices (`MIND_SETTINGS_FIELD`), as `peek` reads its Blocks: a Mind
     * that isn't loaded is read from what is stored and left unloaded.
     */
    readSettings<T>(mindId: string, look: (settings: Y.Map<unknown>) => T): T {
      const mind = loaded.get(mindId);
      if (mind) return look(mind.doc.getMap(MIND_SETTINGS_FIELD));
      const { doc } = fromStorage(mindId);
      try {
        return look(doc.getMap(MIND_SETTINGS_FIELD));
      } finally {
        doc.destroy();
      }
    },

    /** Changes the Mind's comments in one transaction, stored and reported like `edit`. */
    editComments<T>(mindId: string, change: (comments: Y.Map<unknown>) => T): T {
      const mind = load(mindId);
      requireWritable(mind);
      let result: T | undefined;
      try {
        mind.doc.transact(() => {
          result = change(mind.doc.getMap(MIND_COMMENTS_FIELD));
          stampContentVersion(mind.doc);
        }, CORE_ORIGIN);
      } finally {
        flush(mindId, mind);
      }
      return result as T;
    },

    /** Changes the Mind's own choices in one transaction, stored and reported like `edit`. */
    editSettings<T>(mindId: string, change: (settings: Y.Map<unknown>) => T): T {
      const mind = load(mindId);
      requireWritable(mind);
      let result: T | undefined;
      try {
        mind.doc.transact(() => {
          result = change(mind.doc.getMap(MIND_SETTINGS_FIELD));
          stampContentVersion(mind.doc);
        }, CORE_ORIGIN);
      } finally {
        flush(mindId, mind);
      }
      return result as T;
    },

    /**
     * Changes the Mind's own choices as stored, for an upgrade the User didn't make: no edit is
     * reported, so the Note keeps its edited time and its title. A Mind in Recently deleted
     * (`deletedAt`) gets the change stored deleted with it, so its restore brings it back. A Mind
     * a newer version wrote is left as it is. Throws `MindDamagedError` when what is stored can't
     * be read, and a failed write as it is. Only for a Mind that isn't loaded, as when the core
     * starts.
     */
    upgradeStoredSettings(
      mindId: string,
      deletedAt: string | null,
      change: (settings: Y.Map<unknown>) => void,
    ): void {
      if (loaded.has(mindId)) throw new Error(`Mind ${mindId} is loaded: change it as an edit.`);
      const rows = storedRows(mindId, deletedAt !== null);
      let doc: Y.Doc;
      try {
        doc = docOf(rows);
      } catch (error) {
        throw new MindDamagedError(mindId, error);
      }
      try {
        if (contentVersionOf(doc) > CONTENT_SCHEMA_VERSION) return;
        const updates: Uint8Array[] = [];
        doc.on("update", (update: Uint8Array) => updates.push(update));
        doc.transact(() => change(doc.getMap(MIND_SETTINGS_FIELD)), CORE_ORIGIN);
        const at = now();
        for (const update of updates) insert(mindId, update, at, deletedAt);
      } finally {
        doc.destroy();
      }
    },

    isLoaded(mindId: string): boolean {
      return loaded.has(mindId);
    },

    /**
     * Throws `MindReadOnlyError` for a Mind a newer version wrote, as `edit` does, for a change
     * made outside `edit` that must be refused before anything of it is written (#3371).
     */
    requireWritable(mindId: string): void {
      requireWritable(load(mindId));
    },

    /**
     * Compacts the Mind and drops its document from memory. Does nothing if it isn't loaded.
     * Changes that still can't be stored keep it in memory, still tried again.
     */
    close(mindId: string): void {
      const mind = loaded.get(mindId);
      if (!mind || mind.deletedAt !== null) return;
      flush(mindId, mind);
      if (!store(mindId, mind, [])) return;
      // A Mind a newer version wrote is left exactly as stored.
      if (contentVersionOf(mind.doc) <= CONTENT_SCHEMA_VERSION) compact(mindId, mind);
      unload(mindId);
    },

    /**
     * Marks the Mind's content deleted, in the transaction that deletes the Mind; `removed`
     * follows once that commits.
     */
    remove(mindId: string, at: string): void {
      updates.softDelete(mindId, at);
    },

    /**
     * The Mind's deletion at `at` committed: its document leaves memory. Changes that still
     * wait are stored deleted with it, or stay in memory, tried again, until they are.
     */
    removed(mindId: string, at: string): void {
      const mind = loaded.get(mindId);
      if (!mind) return;
      // Only now: had the deletion rolled back, later typing would be stored as deleted.
      mind.deletedAt = at;
      if (!mind.unsaved || store(mindId, mind, [])) unload(mindId);
    },

    /**
     * Brings back the content `remove` marked deleted at `deletedAt`, in the transaction that
     * restores the Mind; `restored` follows once that commits.
     */
    restore(mindId: string, deletedAt: string): void {
      updates.restore(mindId, now(), deletedAt);
    },

    /**
     * The Mind's restore committed: what still waits is live again, and the unsaved-changes
     * notice hears of it. Only now: had the restore rolled back, the Mind is still deleted.
     */
    restored(mindId: string, deletedAt: string): void {
      const mind = loaded.get(mindId);
      if (mind?.deletedAt !== deletedAt) return;
      mind.deletedAt = null;
      const { unsaved } = mind;
      if (unsaved) {
        options.unsaved?.(mindId, {
          count: unsaved.count,
          failure: unsaved.failure,
          deleted: false,
        });
      }
    },

    /** Drops a Mind deleted for good from memory, with what of it still waits. */
    forget(mindId: string): void {
      const mind = loaded.get(mindId);
      if (mind?.unsaved) {
        console.error(
          `${mind.unsaved.count} changes to Mind ${mindId} couldn't be stored before it was deleted for good.`,
          mind.unsaved.failure,
        );
        options.unsaved?.(mindId, null);
      }
      unload(mindId);
    },

    /** Tries once more to store what is waiting. */
    storeWaiting(): void {
      for (const [mindId, mind] of [...loaded]) if (mind.unsaved) store(mindId, mind, []);
    },

    /** Drops every document from memory, storing first what couldn't be stored before. */
    closeAll(): void {
      for (const [mindId, mind] of [...loaded]) {
        flush(mindId, mind);
        if (!store(mindId, mind, [])) {
          console.error(
            `${mind.unsaved?.count ?? 0} changes to Mind ${mindId} couldn't be stored before quitting, and are lost.`,
            mind.unsaved?.failure,
          );
        }
        unload(mindId);
      }
    },
  };
}
