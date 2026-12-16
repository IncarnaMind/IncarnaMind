/**
 * Last active Note conversation per connected AI pairing on this device (#1741): stored in SQLite
 * (`device_settings`) rather than Chromium `localStorage` when a window selects or starts a
 * conversation, so it survives an immediate exit without being overwritten by turns stored in
 * another conversation.
 */
import { isRecord } from "../errors";
import type { Database } from "../storage";

const ACTIVE_KEY = "noteActiveConversations";

/** Per-pairing active conversation map kept on this device (`null` means explicit New conversation). */
export function read(db: Database): Record<string, string | null> {
  const row = db.get<{ value: string }>(
    "SELECT value FROM device_settings WHERE key = ? AND deleted_at IS NULL",
    [ACTIVE_KEY],
  );
  if (!row) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(row.value);
  } catch {
    return {};
  }
  if (!isRecord(parsed)) return {};
  const out: Record<string, string | null> = {};
  for (const [pairingId, value] of Object.entries(parsed)) {
    if (typeof value === "string" || value === null) out[pairingId] = value;
  }
  return out;
}

function write(
  db: Database,
  newId: () => string,
  at: string,
  activeByPairing: Readonly<Record<string, string | null>>,
): void {
  const json = JSON.stringify(activeByPairing);
  const existing = db.get<{ id: string }>(
    "SELECT id FROM device_settings WHERE key = ? AND deleted_at IS NULL",
    [ACTIVE_KEY],
  );
  if (existing) {
    db.run("UPDATE device_settings SET value = ?, updated_at = ? WHERE id = ?", [
      json,
      at,
      existing.id,
    ]);
  } else {
    db.run(
      "INSERT INTO device_settings (id, key, value, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
      [newId(), ACTIVE_KEY, json, at, at],
    );
  }
}

/** Records `conversationId` (`null` for blank New conversation) as active for `pairingId`. */
export function set(
  db: Database,
  newId: () => string,
  at: string,
  pairingId: string,
  conversationId: string | null,
): void {
  const current = read(db);
  if (Object.hasOwn(current, pairingId) && current[pairingId] === conversationId) return;
  write(db, newId, at, { ...current, [pairingId]: conversationId });
}

/** Clears active pointers targeting any conversation in `deletedIds` to `null`. */
export function clear(
  db: Database,
  newId: () => string,
  at: string,
  deletedIds: readonly string[],
): void {
  if (deletedIds.length === 0) return;
  const gone = new Set(deletedIds);
  const current = read(db);
  let changed = false;
  const next: Record<string, string | null> = { ...current };
  for (const [pairingId, activeId] of Object.entries(current)) {
    if (activeId !== null && gone.has(activeId)) {
      next[pairingId] = null;
      changed = true;
    }
  }
  if (changed) write(db, newId, at, next);
}

/** Removes `pairingId` from the active-conversation record when the connection is removed. */
export function dropPairing(
  db: Database,
  newId: () => string,
  at: string,
  pairingId: string,
): void {
  const current = read(db);
  if (!Object.hasOwn(current, pairingId)) return;
  const { [pairingId]: _gone, ...rest } = current;
  write(db, newId, at, rest);
}

/** Newest live conversation that touched `mindId` (for `pairingId` when given), breaking tied timestamps by insertion order. */
export function latestFor(db: Database, mindId: string, pairingId?: string): string | null {
  return (
    db.get<{ id: string }>(
      `SELECT c.id FROM own_ai_conversations c
       JOIN own_ai_conversation_notes n
         ON n.conversation_id = c.id AND n.mind_id = ? AND n.deleted_at IS NULL
       JOIN own_ai_turns t ON t.conversation_id = c.id AND t.deleted_at IS NULL
       WHERE c.deleted_at IS NULL ${pairingId ? "AND c.pairing_id = ?" : ""}
       GROUP BY c.id
       ORDER BY MAX(t.created_at) DESC, c.updated_at DESC, MAX(t.rowid) DESC, c.rowid DESC
       LIMIT 1`,
      pairingId ? [mindId, pairingId] : [mindId],
    )?.id ?? null
  );
}
