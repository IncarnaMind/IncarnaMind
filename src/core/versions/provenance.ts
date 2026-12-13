import type { Database } from "../storage";

export interface CheckpointProvenance {
  actorKind: "user" | "ai" | "assistant" | "export" | "restore";
  agent?: string | null;
  pairingId?: string | null;
  conversationId?: string | null;
  turnId?: string | null;
  request?: string | null;
  restoredFrom?: string | null;
}

export interface DeckActorInput {
  documentId: string;
  contentHash: string;
  actorKind: "user" | "ai" | "restore";
  agent?: string | null;
  pairingId?: string | null;
  request?: string | null;
  restoredFromId?: string | null;
}

export interface HandedProvRow {
  version_number: number | bigint | null;
  pairing_id: string;
  agent: string;
  pairing_name: string | null;
  pairing_client: string | null;
  conv_id: string | null;
  conv_title: string | null;
  turn_request: string | null;
  conv_first_request: string | null;
}

/** Reads `restored_from` version numbers for a handed file's versions. */
export function handedRestoredFromMap(db: Database, fileId: string): Map<string, number> {
  const rows = db.all<{ id: string; restored_from: number | bigint | null }>(
    `SELECT id, restored_from FROM agent_file_versions
     WHERE file_id = ? AND deleted_at IS NULL AND restored_from IS NOT NULL`,
    [fileId],
  );
  return new Map(rows.map((r) => [r.id, Number(r.restored_from)]));
}

/** Reads AI output provenance rows for a handed file, indexed by version number. */
export function handedProvenanceFor(db: Database, fileId: string) {
  const rows = db.all<HandedProvRow>(
    `SELECT o.version_number, o.pairing_id, o.agent,
            p.name AS pairing_name, p.client AS pairing_client,
            c.id AS conv_id, c.title AS conv_title,
            t.request AS turn_request,
            (SELECT t0.request FROM own_ai_turns t0
             WHERE t0.conversation_id = c.id AND t0.deleted_at IS NULL
             ORDER BY t0.created_at ASC, t0.rowid ASC LIMIT 1) AS conv_first_request
     FROM ai_outputs o
     LEFT JOIN agent_pairings p ON p.id = o.pairing_id
     LEFT JOIN own_ai_conversations c ON c.id = o.conversation_id AND c.deleted_at IS NULL
     LEFT JOIN own_ai_turns t ON t.id = o.turn_id AND t.deleted_at IS NULL
     WHERE o.kind IN ('file', 'word') AND o.target_id = ? AND o.deleted_at IS NULL
     ORDER BY o.updated_at DESC, o.rowid DESC`,
    [fileId],
  );
  const byNumber = new Map<number, HandedProvRow>();
  let fallback: HandedProvRow | null = null;
  for (const row of rows) {
    if (row.version_number !== null) {
      const num = Number(row.version_number);
      if (!byNumber.has(num)) byNumber.set(num, row);
    } else if (fallback === null) {
      fallback = row;
    }
  }
  return { byNumber, fallback };
}

/** Records who made an already-inserted `mind_checkpoints` row (#4171). */
export function stampCheckpoint(
  db: Database,
  checkpointId: string,
  provenance: CheckpointProvenance,
  at: string,
): void {
  db.run(
    `UPDATE mind_checkpoints
     SET actor_kind = ?, agent = ?, pairing_id = ?, conversation_id = ?, turn_id = ?,
         request = ?, restored_from = ?, updated_at = ?
     WHERE id = ? AND deleted_at IS NULL`,
    [
      provenance.actorKind,
      provenance.agent ?? null,
      provenance.pairingId ?? null,
      provenance.conversationId ?? null,
      provenance.turnId ?? null,
      provenance.request ?? null,
      provenance.restoredFrom ?? null,
      at,
      checkpointId,
    ],
  );
}

/** Records which earlier version number a restored `agent_file_versions` row came from. */
export function setHandedRestoredFrom(
  db: Database,
  versionId: string,
  fromNumber: number,
  at: string,
): void {
  db.run(
    "UPDATE agent_file_versions SET restored_from = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL",
    [BigInt(fromNumber), at, versionId],
  );
}

/** Records who made a version of a User's own deck (`deck_version_actors`). */
export function recordDeckActor(
  db: Database,
  newId: () => string,
  now: () => string,
  input: DeckActorInput,
): void {
  const at = now();
  db.run(
    `INSERT INTO deck_version_actors
       (id, document_id, content_hash, actor_kind, agent, pairing_id, request,
        restored_from_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      newId(),
      input.documentId,
      input.contentHash,
      input.actorKind,
      input.agent ?? null,
      input.pairingId ?? null,
      input.request ?? null,
      input.restoredFromId ?? null,
      at,
      at,
    ],
  );
}
