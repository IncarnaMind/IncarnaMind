/**
 * Where a Mind's Blocks came from (#201): a Note added from an Answer in the
 * assistant keeps a link back to it, one reference (`ArtifactReference`,
 * ADR-0017) by Block id in the Mind's Yjs document (`MIND_ORIGINS_FIELD`).
 * Kept beside the Blocks, not in their attributes, so an older version's
 * editor, which strips attributes it doesn't know, leaves it alone. A Block
 * deleted since leaves its entry unused. Shared by the core and the renderer.
 */
import type * as Y from "yjs";
import {
  type BlockOrigin,
  MIND_GIVEN_ORIGINS_FIELD,
  MIND_ORIGINS_FIELD,
  MIND_REPLACED_ORIGINS_FIELD,
} from "../core/api";
import { isRecord } from "../core/errors";
import { parseReference } from "../core/references";

const originsOf = (doc: Y.Doc): Y.Map<unknown> => doc.getMap(MIND_ORIGINS_FIELD);
const replacedOf = (doc: Y.Doc): Y.Map<unknown> => doc.getMap(MIND_REPLACED_ORIGINS_FIELD);
const givenOf = (doc: Y.Doc): Y.Map<unknown> => doc.getMap(MIND_GIVEN_ORIGINS_FIELD);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The maps beside the Blocks that say where they came from, which an Undo of a decision takes back with the text. */
export const originMaps = (doc: Y.Doc): Y.Map<unknown>[] => [originsOf(doc), replacedOf(doc)];

/** A Block's origin read from stored or received data, or null when it isn't one. */
export function parseOrigin(value: unknown): BlockOrigin | null {
  if (typeof value !== "object" || value === null) return null;
  const { from, question } = value as Record<string, unknown>;
  const reference = parseReference(from);
  if (!reference) return null;
  return { from: reference, question: typeof question === "string" ? question : "" };
}

/** One Block's origin, or null when it wasn't added from an Answer. */
export const originOf = (doc: Y.Doc, blockId: string): BlockOrigin | null =>
  parseOrigin(originsOf(doc).get(blockId));

/** Every Block's origin in the Mind, by Block id. */
export function allOrigins(doc: Y.Doc): Map<string, BlockOrigin> {
  const origins = new Map<string, BlockOrigin>();
  originsOf(doc).forEach((value, blockId) => {
    const origin = parseOrigin(value);
    if (origin) origins.set(blockId, origin);
  });
  return origins;
}

/**
 * The conversation a Mind came from (#1940): the origin of the first Block added
 * from an Answer, whose chat the Mind's ⋯ opens. Null for a Mind written by hand.
 */
export function conversationOrigin(origins: ReadonlyMap<string, BlockOrigin>): BlockOrigin | null {
  for (const origin of origins.values()) {
    if (origin.from.artifactKind === "conversation") return origin;
  }
  return null;
}

/** Gives these Blocks one origin. Call it in the transaction that adds them, where there is one. */
export function setOrigins(doc: Y.Doc, blockIds: readonly string[], origin: BlockOrigin): void {
  const origins = originsOf(doc);
  const stored = { from: origin.from, question: origin.question };
  doc.transact(() => {
    for (const blockId of blockIds) origins.set(blockId, stored);
  });
}

/**
 * Gives Blocks the origin of `request`'s change, keeping the origin each had before, which
 * rejecting that change in the Block puts back (`restoreOrigins`).
 */
export function setOriginsOf(
  doc: Y.Doc,
  request: string,
  blockIds: readonly string[],
  origin: BlockOrigin,
): void {
  const origins = originsOf(doc);
  const replaced = replacedOf(doc);
  const kept = replaced.get(request);
  const before: Record<string, unknown> = isRecord(kept) ? { ...kept } : {};
  for (const blockId of blockIds) {
    if (origins.has(blockId) && !(blockId in before)) before[blockId] = origins.get(blockId);
  }
  doc.transact(() => {
    if (Object.keys(before).length > 0) replaced.set(request, before);
    givenOf(doc).set(request, { from: origin.from, question: origin.question });
    setOrigins(doc, blockIds, origin);
  });
}

/**
 * Puts back in each of these Blocks the origin it had before all of `requests` changed it
 * (`setOriginsOf`), in the caller's transaction. It walks back from the Block's origin through the
 * request that gave it, so the order the requests stand in doesn't matter (#4612). A request from
 * an older version, which kept no record of what it gave, is followed when no other one matches.
 */
export function restoreOrigins(
  doc: Y.Doc,
  requests: readonly string[],
  blockIds: Iterable<string>,
): void {
  const origins = originsOf(doc);
  const given = givenOf(doc);
  for (const blockId of blockIds) {
    const replacedBy = new Map<string, unknown>();
    for (const request of requests) {
      const before = replacedOf(doc).get(request);
      if (isRecord(before) && blockId in before) replacedBy.set(request, before[blockId]);
    }
    let origin = origins.get(blockId);
    while (replacedBy.size > 0) {
      const waiting = [...replacedBy.keys()];
      const next =
        waiting.find((request) => same(given.get(request), origin)) ??
        waiting.find((request) => !given.has(request));
      if (next === undefined) break;
      origin = replacedBy.get(next);
      replacedBy.delete(next);
    }
    if (!same(origins.get(blockId), origin)) origins.set(blockId, origin);
  }
}

/** Sets `to`'s origins to `from`'s wherever they differ, in the caller's transaction. */
export function copyOrigins(from: Y.Doc, to: Y.Doc): void {
  const source = originsOf(from);
  const target = originsOf(to);
  source.forEach((value, blockId) => {
    if (!same(target.get(blockId), value)) target.set(blockId, value);
  });
  for (const blockId of [...target.keys()]) if (!source.has(blockId)) target.delete(blockId);
}

export function removeOrigins(doc: Y.Doc, blockIds: readonly string[]): void {
  const origins = originsOf(doc);
  doc.transact(() => {
    for (const blockId of blockIds) if (origins.has(blockId)) origins.delete(blockId);
  });
}

/** Calls `listener` whenever an origin is set or removed, on any device. Returns how to stop. */
export function observeOrigins(doc: Y.Doc, listener: () => void): () => void {
  const origins = originsOf(doc);
  const onChange = () => listener();
  origins.observe(onChange);
  return () => origins.unobserve(onChange);
}
