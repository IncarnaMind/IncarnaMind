/**
 * Persisted record of the latest AI change that applied directly to a Note (#3655), kept in
 * `MIND_SETTINGS_FIELD` so the changed Blocks stay marked with Undo across typing elsewhere and
 * across reloads until the User undoes or dismisses it.
 */
import type * as Y from "yjs";
import { MIND_SETTINGS_FIELD } from "../core/api";
import { type AppliedBlockRevertEntry, isAppliedBlockRevertEntry } from "./appliedBlockRevert";

export const APPLIED_CHANGE_KEY = "appliedChange";

/** Most Block ids a record keeps; a change over it keeps the first ones and no Undo. */
export const MAX_APPLIED_BLOCK_IDS = 2_000;

export interface AppliedChangeRecord {
  id: string;
  /** Who made the change (outside agent name), or null for the built-in Assistant. */
  agent: string | null;
  /** ISO 8601 UTC timestamp when the change applied. */
  appliedAt: string;
  /** Top-level Block ids touched by the change, in document order. */
  blockIds: string[];
  changed: number;
  added: number;
  tables: number;
  removedText?: string;
  addedText?: string;
  namedStart?: string;
  namedAdded?: boolean;
  /** Pre-edit Checkpoint id when saved (for History), never restored wholesale by the card's Undo. */
  checkpointId: string | null;
  /** Exact before/after snapshots of only the Blocks this change touched, for safe in-place Undo. */
  revert?: AppliedBlockRevertEntry[];
  /** The requests it accepted: its Undo puts back the origins they gave Blocks (`restoreOrigins`). */
  requests?: string[];
}

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === "string" && value !== "";

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0;

/** Reads the persisted applied-change record from `MIND_SETTINGS_FIELD`, or null if absent/invalid. */
export function readAppliedChangeRecord(
  settings: Y.Map<unknown> | null | undefined,
): AppliedChangeRecord | null {
  if (!settings) return null;
  const raw = settings.get(APPLIED_CHANGE_KEY);
  if (typeof raw !== "object" || raw === null) return null;
  const rec = raw as Record<string, unknown>;
  if (
    !isNonEmptyString(rec.id) ||
    (rec.agent !== null && !isNonEmptyString(rec.agent)) ||
    !isNonEmptyString(rec.appliedAt) ||
    !Array.isArray(rec.blockIds) ||
    !isCount(rec.changed) ||
    !isCount(rec.added) ||
    !isCount(rec.tables) ||
    (rec.checkpointId !== null && !isNonEmptyString(rec.checkpointId))
  ) {
    return null;
  }
  const blockIds = rec.blockIds.filter(isNonEmptyString);
  const requests = Array.isArray(rec.requests) ? rec.requests.filter(isNonEmptyString) : [];
  const revert =
    Array.isArray(rec.revert) && rec.revert.every(isAppliedBlockRevertEntry)
      ? rec.revert
      : undefined;
  return {
    id: rec.id,
    agent: rec.agent,
    appliedAt: rec.appliedAt,
    blockIds,
    changed: rec.changed,
    added: rec.added,
    tables: rec.tables,
    ...(isNonEmptyString(rec.removedText) && { removedText: rec.removedText }),
    ...(isNonEmptyString(rec.addedText) && { addedText: rec.addedText }),
    ...(isNonEmptyString(rec.namedStart) && { namedStart: rec.namedStart }),
    ...(typeof rec.namedAdded === "boolean" && { namedAdded: rec.namedAdded }),
    checkpointId: rec.checkpointId,
    ...(revert && revert.length > 0 && { revert }),
    ...(requests.length > 0 && { requests }),
  };
}

/** Reads the persisted applied-change record from a Mind's Yjs doc. */
export const appliedChangeRecordOf = (doc: Y.Doc | null | undefined): AppliedChangeRecord | null =>
  doc ? readAppliedChangeRecord(doc.getMap<unknown>(MIND_SETTINGS_FIELD)) : null;

/** Stores or clears (`null`) the persisted applied-change record in `MIND_SETTINGS_FIELD`. */
export function writeAppliedChangeRecord(
  settings: Y.Map<unknown>,
  record: AppliedChangeRecord | null,
): void {
  if (record === null) {
    if (settings.has(APPLIED_CHANGE_KEY)) settings.delete(APPLIED_CHANGE_KEY);
    return;
  }
  const overCap = record.blockIds.length > MAX_APPLIED_BLOCK_IDS;
  settings.set(APPLIED_CHANGE_KEY, {
    id: record.id,
    agent: record.agent,
    appliedAt: record.appliedAt,
    blockIds: record.blockIds.slice(0, MAX_APPLIED_BLOCK_IDS),
    changed: record.changed,
    added: record.added,
    tables: record.tables,
    ...(record.removedText !== undefined && { removedText: record.removedText }),
    ...(record.addedText !== undefined && { addedText: record.addedText }),
    ...(record.namedStart !== undefined && { namedStart: record.namedStart }),
    ...(record.namedAdded !== undefined && { namedAdded: record.namedAdded }),
    checkpointId: record.checkpointId,
    ...(!overCap && record.revert && record.revert.length > 0 && { revert: record.revert }),
    ...(record.requests && record.requests.length > 0 && { requests: [...record.requests] }),
  });
}

/** Updates only the checkpointId on a matching applied-change record once an async save resolves. */
export function attachAppliedCheckpoint(
  doc: Y.Doc,
  recordId: string,
  checkpointId: string,
  origin?: unknown,
): void {
  const settings = doc.getMap<unknown>(MIND_SETTINGS_FIELD);
  const current = readAppliedChangeRecord(settings);
  if (!current || current.id !== recordId || current.checkpointId === checkpointId) return;
  doc.transact(() => {
    writeAppliedChangeRecord(settings, { ...current, checkpointId });
  }, origin);
}
