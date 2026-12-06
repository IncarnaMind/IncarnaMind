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
