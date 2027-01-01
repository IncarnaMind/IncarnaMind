import * as Y from "yjs";
import { isCheckKey } from "../shared/markKeys";
import {
  CONTENT_SCHEMA_VERSION,
  CONTENT_SCHEMA_VERSION_KEY,
  MIND_CONTENT_FIELD,
  MIND_FIGURE_RUNS_FIELD,
  MIND_SETTINGS_FIELD,
} from "./api";
import { readContentVersion } from "./mindAccess";

/** Which retention projections need to be refreshed when a Mind's changes are persisted. */
export interface PersistedTouch {
  readonly checkMarks: boolean;
  readonly figures: boolean;
}

/** Tracks whether edits since the last save touched check marks or figure sources. */
export function trackPersistedTouch(
  doc: Y.Doc,
  initialDirty = false,
): {
  take(forceAll: boolean): PersistedTouch;
  reset(): void;
} {
  let checkMarks = initialDirty;
  let figures = initialDirty;
  const seenChecks = new Map<string, string>();
  const clearSeenOnDelete = () => {
    seenChecks.clear();
  };
  doc.getMap(MIND_FIGURE_RUNS_FIELD).observeDeep(() => {
    figures = true;
  });
  doc.getXmlFragment(MIND_CONTENT_FIELD).observeDeep((events) => {
    for (const event of events) {
      if (!(event instanceof Y.YTextEvent)) {
        checkMarks = true;
        figures = true;
        clearSeenOnDelete();
        return;
      }
      for (const op of event.delta) {
        if (op.delete !== undefined || (op.insert !== undefined && typeof op.insert !== "string")) {
          checkMarks = true;
          figures = true;
          clearSeenOnDelete();
          return;
        }
        if (op.attributes) {
          for (const [key, val] of Object.entries(op.attributes)) {
            if (!isCheckKey(key)) continue;
            if (val == null) {
              seenChecks.delete(key);
              checkMarks = true;
              figures = true;
              continue;
            }
            const sig = typeof val === "object" ? JSON.stringify(val) : String(val);
            if (seenChecks.get(key) === sig) continue;
            seenChecks.set(key, sig);
            checkMarks = true;
            if (typeof val === "object" && "figures" in val && val.figures != null) {
              figures = true;
            }
          }
        }
      }
    }
  });
  return {
    take: (forceAll) => (forceAll ? { checkMarks: true, figures: true } : { checkMarks, figures }),
    reset: () => {
      checkMarks = false;
      figures = false;
    },
  };
}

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

export function missesEarlier(doc: Y.Doc, update: Uint8Array): boolean {
  const { from } = Y.parseUpdateMeta(update);
  const have = Y.decodeStateVector(Y.encodeStateVector(doc));
  return [...from].some(([client, clock]) => clock > (have.get(client) ?? 0));
}

export const hasPendingMindChanges = (doc: Y.Doc) =>
  doc.store.pendingStructs !== null || doc.store.pendingDs !== null;

/** A table's element name in a stored Yjs update. */
export const TABLE_NAME = new Uint8Array([5, ...new TextEncoder().encode("table")]);

export function holdsBytes(bytes: Uint8Array, part: Uint8Array): boolean {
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
export function stampContentVersion(doc: Y.Doc): void {
  const settings = doc.getMap(MIND_SETTINGS_FIELD);
  const recorded = settings.get(CONTENT_SCHEMA_VERSION_KEY);
  if (
    recorded !== readContentVersion(recorded) ||
    readContentVersion(recorded) < CONTENT_SCHEMA_VERSION
  ) {
    settings.set(CONTENT_SCHEMA_VERSION_KEY, CONTENT_SCHEMA_VERSION);
  }
}

export function mergeRestoredContent(
  doc: Y.Doc,
  read: () => Y.Doc,
  upgrade: ((blocks: Y.XmlFragment) => boolean) | undefined,
  origin: unknown,
): void {
  const stored = read();
  try {
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(stored));
  } finally {
    stored.destroy();
  }
  doc.transact(() => {
    if (
      contentVersionOf(doc) <= CONTENT_SCHEMA_VERSION &&
      upgrade?.(doc.getXmlFragment(MIND_CONTENT_FIELD))
    )
      stampContentVersion(doc);
  }, origin);
}

/** Reads a Mind's stored state, Blocks and settings in one decode with yields (#3822). */
export async function inspectStoredDoc<T>(
  loadedDoc: Y.Doc | undefined,
  readRows: () => readonly { data: Uint8Array }[],
  docOfAsync: (rows: readonly { data: Uint8Array }[]) => Promise<Y.Doc>,
  yieldTurn: () => Promise<void>,
  look: (snapshot: {
    state: Uint8Array;
    blocks: Y.XmlFragment;
    settings: Y.Map<unknown>;
    yieldTurn: () => Promise<void>;
  }) => Promise<T>,
  needsAsync?: (blocks: Y.XmlFragment) => boolean,
): Promise<T> {
  if (loadedDoc) {
    const t0 = performance.now();
    const state = Y.encodeStateAsUpdate(loadedDoc);
    const blocks = loadedDoc.getXmlFragment(MIND_CONTENT_FIELD);
    const settings = loadedDoc.getMap(MIND_SETTINGS_FIELD);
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
  const rows = readRows();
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
}
