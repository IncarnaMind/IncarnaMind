import * as Y from "yjs";
import {
  CONTENT_SCHEMA_VERSION,
  CONTENT_SCHEMA_VERSION_KEY,
  MIND_CONTENT_FIELD,
  MIND_SETTINGS_FIELD,
} from "./api";
import { readContentVersion } from "./mindAccess";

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
