import * as Y from "yjs";
import { MIND_CONTENT_FIELD, MIND_SETTINGS_FIELD } from "../api";
import { isRecord, NotFoundError } from "../errors";
import { docOf } from "../proposals/merge";
import type { Database } from "../storage";
import { cleanRequest, displayAgent } from "./actorHelpers";
import type { VersionActor } from "./types";

export interface CheckpointMetaRow {
  id: string;
  reason: string;
  created_at: string;
  updated_at: string;
  name: string | null;
  detail: string | null;
  actor_kind: string | null;
  agent: string | null;
  pairing_id: string | null;
  conversation_id: string | null;
  turn_id: string | null;
  request: string | null;
  restored_from: string | null;
  pairing_name: string | null;
  pairing_client: string | null;
  turn_request: string | null;
  conv_title: string | null;
  conv_first_request: string | null;
}

export interface LegacyNoteOutputRow {
  id: string;
  pairing_id: string;
  agent: string;
  conversation_id: string | null;
  turn_id: string | null;
  snapshot: Uint8Array | null;
  created_at: string;
  updated_at: string;
  pairing_name: string | null;
  pairing_client: string | null;
  turn_request: string | null;
  conv_title: string | null;
  conv_first_request: string | null;
}

const ordered = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(ordered)
    : isRecord(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, ordered(value[key])]),
        )
      : value;

export function writtenFingerprint(bytes: Uint8Array): string {
  const doc = docOf(bytes);
  try {
    return JSON.stringify(
      [...doc.share.keys()]
        .filter((name) => name !== MIND_SETTINGS_FIELD)
        .sort()
        .map((name) =>
          name === MIND_CONTENT_FIELD
            ? ([name, doc.getXmlFragment(name).toString()] as const)
            : ([name, ordered(doc.getMap(name).toJSON())] as const),
        )
        .filter(([, val]) => val !== "" && !(isRecord(val) && Object.keys(val).length === 0)),
    );
  } finally {
    doc.destroy();
  }
}

export function queryCheckpointMeta(db: Database, mindId: string): CheckpointMetaRow[] {
  return db.all<CheckpointMetaRow>(
    `SELECT cp.id, cp.reason, cp.created_at, cp.updated_at, cp.name, cp.detail,
            cp.actor_kind, cp.agent, cp.pairing_id, cp.conversation_id, cp.turn_id,
            cp.request, cp.restored_from,
            p.name AS pairing_name, p.client AS pairing_client,
            t.request AS turn_request,
            c.title AS conv_title,
            (SELECT t0.request FROM own_ai_turns t0
             WHERE t0.conversation_id = c.id AND t0.deleted_at IS NULL
             ORDER BY t0.created_at ASC, t0.rowid ASC LIMIT 1) AS conv_first_request
     FROM mind_checkpoints cp
     LEFT JOIN agent_pairings p ON p.id = cp.pairing_id
     LEFT JOIN own_ai_conversations c ON c.id = cp.conversation_id AND c.deleted_at IS NULL
     LEFT JOIN own_ai_turns t ON t.id = cp.turn_id AND t.deleted_at IS NULL
     WHERE cp.mind_id = ? AND cp.deleted_at IS NULL
     ORDER BY cp.created_at DESC, cp.rowid DESC`,
    [mindId],
  );
}

export function queryLegacyNoteOutputs(db: Database, mindId: string): LegacyNoteOutputRow[] {
  return db.all<LegacyNoteOutputRow>(
    `SELECT o.id, o.pairing_id, o.agent, o.conversation_id, o.turn_id, o.snapshot,
            o.created_at, o.updated_at,
            p.name AS pairing_name, p.client AS pairing_client,
            t.request AS turn_request,
            c.title AS conv_title,
            (SELECT t0.request FROM own_ai_turns t0
             WHERE t0.conversation_id = c.id AND t0.deleted_at IS NULL
             ORDER BY t0.created_at ASC, t0.rowid ASC LIMIT 1) AS conv_first_request
     FROM ai_outputs o
     LEFT JOIN agent_pairings p ON p.id = o.pairing_id
     LEFT JOIN own_ai_conversations c ON c.id = o.conversation_id AND c.deleted_at IS NULL
     LEFT JOIN own_ai_turns t ON t.id = o.turn_id AND t.deleted_at IS NULL
     WHERE o.kind = 'note' AND o.target_id = ? AND o.deleted_at IS NULL
       AND (o.conversation_id IS NULL OR c.id IS NOT NULL)
     ORDER BY o.updated_at DESC, o.rowid DESC`,
    [mindId],
  );
}

export function actorFromNoteOutput(row: LegacyNoteOutputRow): VersionActor {
  return {
    kind: "ai",
    agent: displayAgent(row.pairing_name, row.pairing_client, row.agent),
    pairingId: row.pairing_id,
    conversationId: row.conversation_id,
    request: cleanRequest(row.turn_request, row.conv_title, row.conv_first_request),
  };
}

export function actorFromCheckpoint(
  row: CheckpointMetaRow,
  matchedOutput: LegacyNoteOutputRow | undefined,
  checkpoints: readonly CheckpointMetaRow[],
): VersionActor {
  if (row.actor_kind === "ai") {
    return {
      kind: "ai",
      agent: displayAgent(row.pairing_name, row.pairing_client, row.agent),
      pairingId: row.pairing_id,
      conversationId: row.conversation_id,
      request: cleanRequest(
        row.turn_request ?? row.request,
        row.conv_title,
        row.conv_first_request,
      ),
    };
  }
  if (row.actor_kind === "assistant") {
    return { kind: "assistant", request: row.request };
  }
  if (row.reason === "export" || row.actor_kind === "export") {
    return { kind: "export", file: row.detail };
  }
  if (row.actor_kind === "restore" || (row.reason === "restore" && row.restored_from !== null)) {
    if (row.restored_from?.startsWith("autosave:")) {
      const source = checkpoints.find((each) => each.id === row.restored_from?.slice(9));
      return {
        kind: "restore",
        fromNumber: null,
        fromName: null,
        fromAutosaveAt: source?.created_at ?? null,
      };
    }
    const fromNum =
      row.restored_from && /^\d+$/.test(row.restored_from) ? Number(row.restored_from) : null;
    return {
      kind: "restore",
      fromNumber: fromNum,
      fromName: fromNum === null ? row.restored_from : null,
    };
  }
  if (matchedOutput) return actorFromNoteOutput(matchedOutput);
  return { kind: "user" };
}

export function readCheckpointBytes(
  db: Database,
  mindId: string,
  checkpointId: string,
): Uint8Array {
  const row = db.get<{ data: Uint8Array }>(
    "SELECT data FROM mind_checkpoints WHERE id = ? AND mind_id = ? AND deleted_at IS NULL",
    [checkpointId, mindId],
  );
  if (!row) throw new NotFoundError({ key: "error.history.gone" });
  return Uint8Array.from(row.data);
}

export function readOutputMeta(
  db: Database,
  mindId: string,
  outputId: string,
): { snapshot: Uint8Array; turnId: string | null } {
  const row = db.get<{ snapshot: Uint8Array | null; turn_id: string | null }>(
    `SELECT snapshot, turn_id FROM ai_outputs
     WHERE id = ? AND kind = 'note' AND target_id = ? AND deleted_at IS NULL AND snapshot IS NOT NULL`,
    [outputId, mindId],
  );
  if (!row?.snapshot) throw new NotFoundError({ key: "error.history.gone" });
  return { snapshot: Uint8Array.from(row.snapshot), turnId: row.turn_id };
}

export function readOutputSnapshotBytes(
  db: Database,
  mindId: string,
  outputId: string,
): Uint8Array {
  return readOutputMeta(db, mindId, outputId).snapshot;
}

export function materializeAiSnapshot(
  db: Database,
  input: {
    id: string;
    mindId: string;
    bytes: Uint8Array;
    at: string;
    agent: string | null;
    pairingId: string | null;
    conversationId: string | null;
    turnId: string | null;
    request: string | null;
  },
): void {
  const doc = docOf(input.bytes);
  let snapshot: Uint8Array;
  try {
    snapshot = Y.encodeSnapshot(Y.snapshot(doc));
  } finally {
    doc.destroy();
  }
  db.run(
    `INSERT INTO mind_checkpoints
       (id, mind_id, reason, data, snapshot, created_at, updated_at, actor_kind, agent, pairing_id, conversation_id, turn_id, request)
     VALUES (?, ?, 'accept', ?, ?, ?, ?, 'ai', ?, ?, ?, ?, ?)`,
    [
      input.id,
      input.mindId,
      input.bytes,
      snapshot,
      input.at,
      input.at,
      input.agent,
      input.pairingId,
      input.conversationId,
      input.turnId,
      input.request,
    ],
  );
}

export function stampRestoredCheckpoints(
  db: Database,
  saveRestore: () => { id: string },
  stamp: (
    id: string,
    provenance: { actorKind: "user" | "restore"; restoredFrom?: string | null },
  ) => void,
  beforeId: string,
  checkpointId: string,
  fromRef: string | null,
): void {
  const beforeRow = db.get<{ reason: string; actor_kind: string | null }>(
    "SELECT reason, actor_kind FROM mind_checkpoints WHERE id = ?",
    [beforeId],
  );
  if (beforeRow && beforeRow.reason === "restore" && beforeRow.actor_kind === null) {
    stamp(beforeId, { actorKind: "user" });
  }
  const after = saveRestore();
  if (after.id !== beforeId && after.id !== checkpointId) {
    stamp(after.id, { actorKind: "restore", restoredFrom: fromRef });
  }
}

export function handedMindVersion<T extends { number: number; mindId: string | null }>(
  versions: readonly T[],
  versionId: string,
): T & { mindId: string } {
  const match = /^v(\d+)$/.exec(versionId);
  const ver = match ? versions.find((v) => v.number === Number(match[1])) : undefined;
  if (!ver?.mindId) throw new NotFoundError({ key: "error.history.gone" });
  return ver as T & { mindId: string };
}
