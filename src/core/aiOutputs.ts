import { mindName } from "../shared/naming";
import { AGENT_CLIENT_DEFINITIONS, type ClientDefinition } from "./agents/clientDefinitions";
import { wordItemOf } from "./agents/wordFiles";
import type {
  AgentClientId,
  AiOutput,
  AiOutputConversation,
  AiOutputKind,
  HandedFile,
} from "./api";
import type { Database } from "./storage";

const HANDED_KINDS: readonly HandedFile["kind"][] = ["pptx", "xlsx", "docx", "pdf"];

interface NoteOutputRow {
  id: string;
  target_id: string;
  title: string;
  pairing_id: string;
  agent: string;
  model: string | null;
  conversation_id: string | null;
  turn_id: string | null;
  created_note: number;
  changed_count: number;
  waiting_count: number;
  first_block_id: string | null;
  request_ids: string;
  created_at: string;
  updated_at: string;
  mind_title: string | null;
  mind_auto_title: string | null;
  mind_deleted_at: string | null;
  pairing_name: string | null;
  pairing_client: string | null;
  conv_id: string | null;
  conv_title: string | null;
  conv_mind_id: string | null;
  conv_first_request: string | null;
}

interface LegacyTurnRow {
  turn_id: string;
  mind_id: string;
  mind_title_snapshot: string;
  changed_count: number;
  created_at: string;
  updated_at: string;
  pairing_id: string;
  conversation_id: string;
  mind_title: string | null;
  mind_auto_title: string | null;
  mind_deleted_at: string | null;
  pairing_name: string | null;
  pairing_client: string | null;
  conv_title: string | null;
  conv_mind_id: string;
  conv_first_request: string | null;
}

interface CanvasOutputRow {
  canvas_id: string;
  title: string;
  pairing_id: string;
  agent: string;
  created_at: string;
  updated_at: string;
  version: number | bigint | null;
  pairing_name: string | null;
  pairing_client: string | null;
  model: string | null;
  conv_id: string | null;
  conv_title: string | null;
  conv_mind_id: string | null;
  conv_first_request: string | null;
}

interface FileOutputRow {
  file_id: string;
  title: string;
  file_kind: string;
  path: string;
  pairing_id: string;
  agent: string;
  document_id: string | null;
  created_at: string;
  updated_at: string;
  version: number | bigint | null;
  size: number | bigint | null;
  doc_name: string | null;
  doc_deleted_at: string | null;
  pairing_name: string | null;
  pairing_client: string | null;
  model: string | null;
  saved_path: string | null;
  conv_id: string | null;
  conv_title: string | null;
  conv_mind_id: string | null;
  conv_first_request: string | null;
}

function parseRequests(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((each): each is string => typeof each === "string" && each !== "")
      : [];
  } catch {
    return [];
  }
}

const CLIENTS_BY_ID: ReadonlyMap<string, ClientDefinition> = new Map(
  AGENT_CLIENT_DEFINITIONS.map((client) => [client.id, client]),
);

function clientOf(raw: string | null): AgentClientId | null {
  if (!raw) return null;
  return CLIENTS_BY_ID.get(raw)?.id ?? null;
}

function programName(
  pairingName: string | null,
  pairingClient: string | null,
  fallbackAgent: string,
): string {
  const named = pairingName?.trim() || fallbackAgent.trim();
  if (named) return named;
  return (pairingClient ? CLIENTS_BY_ID.get(pairingClient)?.name : undefined) ?? "";
}

function conversationOf(
  id: string | null,
  title: string | null,
  firstRequest: string | null,
  mindId: string | null,
): AiOutputConversation | null {
  if (!id) return null;
  const shown = (title?.trim() || firstRequest?.trim() || "").replace(/\s+/g, " ");
  return { id, title: shown, mindId: mindId ?? "" };
}

export interface RecordNoteOutputInput {
  turnId: string;
  conversationId: string;
  mindId: string;
  title: string;
  pairingId: string;
  agent: string;
  model: string | null;
  created: boolean;
  changedCount: number;
  waitingCount: number;
  firstBlockId: string | null;
  requests: readonly string[];
  at?: string;
}

export interface RecordTargetOutputInput {
  kind: Exclude<AiOutputKind, "note">;
  targetId: string;
  title: string;
  pairingId: string;
  agent: string;
  model: string | null;
  conversationId: string | null;
  turnId: string | null;
  savedPath?: string | null;
  at?: string;
}

export interface AiOutputsOptions {
  db: Database;
  now(): string;
  newId(): string;
  changed(): void;
}

/**
 * Local index of everything the User's AI made or changed: Notes written or changed in a Note's
 * conversation turn, Canvas pages (`publish_canvas`), Word files (`save_as_word`), and files handed
 * over (`hand_over_file`). Joins live tables so renames, deletions and pre-existing items stay accurate.
 */
export function createAiOutputs(options: AiOutputsOptions) {
  const { db, now, newId } = options;

  const notify = () => {
    options.changed();
  };

  return {
    recordNoteOutput(input: RecordNoteOutputInput): void {
      const at = input.at ?? now();
      const existing = db.get<{ id: string }>(
        `SELECT id FROM ai_outputs
         WHERE kind = 'note' AND turn_id = ? AND target_id = ? AND deleted_at IS NULL
         LIMIT 1`,
        [input.turnId, input.mindId],
      );
      const requestsJson = JSON.stringify([...new Set(input.requests.filter(Boolean))]);
      if (existing) {
        db.run(
          `UPDATE ai_outputs
           SET title = CASE WHEN ? != '' THEN ? ELSE title END,
               model = COALESCE(?, model),
               created_note = CASE WHEN ? = 1 THEN 1 ELSE created_note END,
               changed_count = ?,
               waiting_count = ?,
               first_block_id = COALESCE(?, first_block_id),
               request_ids = ?,
               updated_at = ?
           WHERE id = ?`,
          [
            input.title,
            input.title,
            input.model,
            input.created ? 1 : 0,
            Math.max(0, input.changedCount),
            Math.max(0, input.waitingCount),
            input.firstBlockId,
            requestsJson,
            at,
            existing.id,
          ],
        );
      } else {
        db.run(
          `INSERT INTO ai_outputs
            (id, kind, target_id, title, pairing_id, agent, model, conversation_id, turn_id,
             created_note, changed_count, waiting_count, first_block_id, request_ids,
             created_at, updated_at)
           VALUES (?, 'note', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            newId(),
            input.mindId,
            input.title,
            input.pairingId,
            input.agent,
            input.model,
            input.conversationId,
            input.turnId,
            input.created ? 1 : 0,
            Math.max(0, input.changedCount),
            Math.max(0, input.waitingCount),
            input.firstBlockId,
            requestsJson,
            at,
            at,
          ],
        );
      }
      notify();
    },

    recordTargetOutput(input: RecordTargetOutputInput): void {
      const at = input.at ?? now();
      const existing = db.get<{ id: string }>(
        `SELECT id FROM ai_outputs
         WHERE kind = ? AND target_id = ? AND deleted_at IS NULL
         ORDER BY updated_at DESC, rowid DESC LIMIT 1`,
        [input.kind, input.targetId],
      );
      if (existing) {
        db.run(
          `UPDATE ai_outputs
           SET title = CASE WHEN ? != '' THEN ? ELSE title END,
               pairing_id = ?,
               agent = ?,
               model = COALESCE(?, model),
               conversation_id = COALESCE(?, conversation_id),
               turn_id = COALESCE(?, turn_id),
               saved_path = COALESCE(?, saved_path),
               updated_at = ?
           WHERE id = ?`,
          [
            input.title,
            input.title,
            input.pairingId,
            input.agent,
            input.model,
            input.conversationId,
            input.turnId,
            input.savedPath ?? null,
            at,
            existing.id,
          ],
        );
      } else {
        db.run(
          `INSERT INTO ai_outputs
            (id, kind, target_id, title, pairing_id, agent, model, conversation_id, turn_id,
             saved_path, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            newId(),
            input.kind,
            input.targetId,
            input.title,
            input.pairingId,
            input.agent,
            input.model,
            input.conversationId,
            input.turnId,
            input.savedPath ?? null,
            at,
            at,
          ],
        );
      }
      notify();
    },

    setTurnModel(turnId: string, model: string | null): void {
      if (!model) return;
      const missing = db.get<{ found: number }>(
        `SELECT 1 AS found FROM ai_outputs
         WHERE turn_id = ? AND deleted_at IS NULL AND (model IS NULL OR model = '')
         LIMIT 1`,
        [turnId],
      );
      if (!missing) return;
      db.run(
        `UPDATE ai_outputs SET model = ?
         WHERE turn_id = ? AND deleted_at IS NULL AND (model IS NULL OR model = '')`,
        [model, turnId],
      );
      notify();
    },

    deleteByConversation(conversationId: string, at: string = now()): void {
      db.run(
        `UPDATE ai_outputs SET deleted_at = ?, updated_at = ?
         WHERE conversation_id = ? AND kind = 'note' AND deleted_at IS NULL`,
        [at, at, conversationId],
      );
      db.run(
        `UPDATE ai_outputs SET conversation_id = NULL, turn_id = NULL, updated_at = ?
         WHERE conversation_id = ? AND kind != 'note' AND deleted_at IS NULL`,
        [at, conversationId],
      );
    },

    notify,

    list(): AiOutput[] {
      const items: AiOutput[] = [];

      const noteRows = db.all<NoteOutputRow>(
        `SELECT o.id, o.target_id, o.title, o.pairing_id, o.agent, o.model,
                o.conversation_id, o.turn_id, o.created_note, o.changed_count,
                o.waiting_count, o.first_block_id, o.request_ids,
                o.created_at, o.updated_at,
                m.title AS mind_title, m.auto_title AS mind_auto_title,
                m.deleted_at AS mind_deleted_at,
                p.name AS pairing_name, p.client AS pairing_client,
                c.id AS conv_id, c.title AS conv_title, c.mind_id AS conv_mind_id,
                (SELECT t0.request FROM own_ai_turns t0
                 WHERE t0.conversation_id = c.id AND t0.deleted_at IS NULL
                 ORDER BY t0.created_at ASC, t0.rowid ASC LIMIT 1) AS conv_first_request
         FROM ai_outputs o
         LEFT JOIN minds m ON m.id = o.target_id
         LEFT JOIN agent_pairings p ON p.id = o.pairing_id
         LEFT JOIN own_ai_conversations c
           ON c.id = o.conversation_id AND c.deleted_at IS NULL
         WHERE o.kind = 'note' AND o.deleted_at IS NULL
           AND (o.conversation_id IS NULL OR c.id IS NOT NULL)
         ORDER BY o.updated_at DESC, o.rowid DESC`,
      );
      const seenTurnMind = new Set<string>();
      for (const row of noteRows) {
        if (row.turn_id) seenTurnMind.add(`${row.turn_id}\n${row.target_id}`);
        const liveMind = row.mind_title !== null && row.mind_deleted_at === null;
        const name = liveMind
          ? mindName({ title: row.mind_title ?? "", autoTitle: row.mind_auto_title ?? "" }) ||
            row.title
          : row.title;
        items.push({
          id: `note:${row.id}`,
          kind: "note",
          name,
          pairingId: row.pairing_id,
          client: clientOf(row.pairing_client),
          program: programName(row.pairing_name, row.pairing_client, row.agent),
          model: row.model,
          createdAt: row.updated_at,
          conversation: conversationOf(
            row.conv_id,
            row.conv_title,
            row.conv_first_request,
            row.conv_mind_id,
          ),
          deleted: !liveMind,
          note: {
            mindId: row.target_id,
            turnId: row.turn_id ?? "",
            created: row.created_note === 1,
            changedCount: row.changed_count,
            waitingCount: row.waiting_count,
            firstBlockId: row.first_block_id,
            requests: parseRequests(row.request_ids),
          },
        });
      }

      // Include turns from before ai_outputs existed that recorded changed_count > 0.
      const legacyTurns = db.all<LegacyTurnRow>(
        `SELECT t.id AS turn_id, t.mind_id, t.mind_title AS mind_title_snapshot,
                t.changed_count, t.created_at, t.updated_at,
                c.pairing_id, c.id AS conversation_id,
                m.title AS mind_title, m.auto_title AS mind_auto_title,
                m.deleted_at AS mind_deleted_at,
                p.name AS pairing_name, p.client AS pairing_client,
                c.title AS conv_title, c.mind_id AS conv_mind_id,
                (SELECT t0.request FROM own_ai_turns t0
                 WHERE t0.conversation_id = c.id AND t0.deleted_at IS NULL
                 ORDER BY t0.created_at ASC, t0.rowid ASC LIMIT 1) AS conv_first_request
         FROM own_ai_turns t
         JOIN own_ai_conversations c ON c.id = t.conversation_id AND c.deleted_at IS NULL
         LEFT JOIN minds m ON m.id = t.mind_id
         LEFT JOIN agent_pairings p ON p.id = c.pairing_id
         WHERE t.deleted_at IS NULL AND t.mind_id != '' AND t.changed_count > 0
         ORDER BY t.updated_at DESC, t.rowid DESC`,
      );
      for (const row of legacyTurns) {
        if (seenTurnMind.has(`${row.turn_id}\n${row.mind_id}`)) continue;
        const liveMind = row.mind_title !== null && row.mind_deleted_at === null;
        const name = liveMind
          ? mindName({ title: row.mind_title ?? "", autoTitle: row.mind_auto_title ?? "" }) ||
            row.mind_title_snapshot
          : row.mind_title_snapshot;
        items.push({
          id: `note:turn:${row.turn_id}`,
          kind: "note",
          name,
          pairingId: row.pairing_id,
          client: clientOf(row.pairing_client),
          program: programName(row.pairing_name, row.pairing_client, ""),
          model: null,
          createdAt: row.updated_at,
          conversation: conversationOf(
            row.conversation_id,
            row.conv_title,
            row.conv_first_request,
            row.conv_mind_id,
          ),
          deleted: !liveMind,
          note: {
            mindId: row.mind_id,
            turnId: row.turn_id,
            created: false,
            changedCount: row.changed_count,
            waitingCount: 0,
            firstBlockId: null,
            requests: [],
          },
        });
      }

      const canvasRows = db.all<CanvasOutputRow>(
        `SELECT cv.id AS canvas_id, cv.title, cv.pairing_id, cv.agent,
                cv.created_at, cv.updated_at,
                (SELECT max(v.number) FROM canvas_versions v
                 WHERE v.canvas_id = cv.id AND v.deleted_at IS NULL) AS version,
                p.name AS pairing_name, p.client AS pairing_client,
                o.model,
                c.id AS conv_id, c.title AS conv_title, c.mind_id AS conv_mind_id,
                (SELECT t0.request FROM own_ai_turns t0
                 WHERE t0.conversation_id = c.id AND t0.deleted_at IS NULL
                 ORDER BY t0.created_at ASC, t0.rowid ASC LIMIT 1) AS conv_first_request
         FROM canvases cv
         LEFT JOIN agent_pairings p ON p.id = cv.pairing_id
         LEFT JOIN ai_outputs o
           ON o.id = (
             SELECT o2.id FROM ai_outputs o2
             WHERE o2.kind = 'canvas' AND o2.target_id = cv.id AND o2.deleted_at IS NULL
             ORDER BY o2.updated_at DESC, o2.rowid DESC LIMIT 1
           )
         LEFT JOIN own_ai_conversations c
           ON c.id = o.conversation_id AND c.deleted_at IS NULL
         WHERE cv.deleted_at IS NULL
         ORDER BY cv.updated_at DESC, cv.rowid DESC`,
      );
      for (const row of canvasRows) {
        items.push({
          id: `canvas:${row.canvas_id}`,
          kind: "canvas",
          name: row.title,
          pairingId: row.pairing_id,
          client: clientOf(row.pairing_client),
          program: programName(row.pairing_name, row.pairing_client, row.agent),
          model: row.model,
          createdAt: row.updated_at,
          conversation: conversationOf(
            row.conv_id,
            row.conv_title,
            row.conv_first_request,
            row.conv_mind_id,
          ),
          deleted: false,
          canvas: {
            canvasId: row.canvas_id,
            version: Number(row.version ?? 1),
          },
        });
      }

      const fileRows = db.all<FileOutputRow>(
        `SELECT f.id AS file_id, f.title, f.kind AS file_kind, f.path,
                f.pairing_id, f.agent, f.document_id, f.created_at, f.updated_at,
                v.number AS version, v.size AS size,
                d.name AS doc_name, d.deleted_at AS doc_deleted_at,
                p.name AS pairing_name, p.client AS pairing_client,
                o.model, o.saved_path,
                c.id AS conv_id, c.title AS conv_title, c.mind_id AS conv_mind_id,
                (SELECT t0.request FROM own_ai_turns t0
                 WHERE t0.conversation_id = c.id AND t0.deleted_at IS NULL
                 ORDER BY t0.created_at ASC, t0.rowid ASC LIMIT 1) AS conv_first_request
         FROM agent_files f
         LEFT JOIN agent_file_versions v
           ON v.id = (
             SELECT v2.id FROM agent_file_versions v2
             WHERE v2.file_id = f.id AND v2.deleted_at IS NULL
             ORDER BY v2.number DESC, v2.rowid DESC LIMIT 1
           )
         LEFT JOIN documents d ON d.id = f.document_id
         LEFT JOIN agent_pairings p ON p.id = f.pairing_id
         LEFT JOIN ai_outputs o
           ON o.id = (
             SELECT o2.id FROM ai_outputs o2
             WHERE o2.kind IN ('word', 'file') AND o2.target_id = f.id AND o2.deleted_at IS NULL
             ORDER BY o2.updated_at DESC, o2.rowid DESC LIMIT 1
           )
         LEFT JOIN own_ai_conversations c
           ON c.id = o.conversation_id AND c.deleted_at IS NULL
         WHERE f.deleted_at IS NULL
         ORDER BY f.updated_at DESC, f.rowid DESC`,
      );
      for (const row of fileRows) {
        const isWord = wordItemOf(row.path) !== null;
        const kind: AiOutputKind = isWord ? "word" : "file";
        const liveDoc =
          row.document_id !== null && row.doc_name !== null && row.doc_deleted_at === null;
        const deleted = row.document_id !== null && !liveDoc;
        const fileKind = HANDED_KINDS.find((each) => each === row.file_kind) ?? "pdf";
        items.push({
          id: `${kind}:${row.file_id}`,
          kind,
          name: liveDoc && row.doc_name ? row.doc_name : row.title,
          pairingId: row.pairing_id,
          client: clientOf(row.pairing_client),
          program: programName(row.pairing_name, row.pairing_client, row.agent),
          model: row.model,
          createdAt: row.updated_at,
          conversation: conversationOf(
            row.conv_id,
            row.conv_title,
            row.conv_first_request,
            row.conv_mind_id,
          ),
          deleted,
          file: {
            fileId: row.file_id,
            documentId: row.document_id,
            fileKind,
            size: Number(row.size ?? 0),
            version: Number(row.version ?? 1),
            savedPath: row.saved_path,
          },
        });
      }

      items.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
      return items;
    },
  };
}

export type AiOutputs = ReturnType<typeof createAiOutputs>;
