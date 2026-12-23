import { mindName } from "../shared/naming";
import { AGENT_CLIENT_DEFINITIONS, type ClientDefinition } from "./agents/clientDefinitions";
import { wordItemOf } from "./agents/wordFiles";
import type {
  AgentClientId,
  AiOutput,
  AiOutputConversation,
  AiOutputKind,
  AiOutputVersion,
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
  has_snapshot: number;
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
  note_changes: string;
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

interface ParsedLegacyNoteChange {
  mindId: string;
  title: string;
  created: boolean;
  changedCount: number;
  waitingCount: number;
  firstBlockId: string | null;
  requests: string[];
}

interface CanvasRow {
  canvas_id: string;
  title: string;
  pairing_id: string;
  agent: string;
  created_at: string;
  updated_at: string;
  pairing_name: string | null;
  pairing_client: string | null;
}

interface CanvasVersionRow {
  canvas_id: string;
  number: number | bigint;
  title: string;
  pairing_id: string | null;
  agent: string | null;
  created_at: string;
  pairing_name: string | null;
  pairing_client: string | null;
}

interface FileRow {
  file_id: string;
  title: string;
  file_kind: string;
  path: string;
  pairing_id: string;
  agent: string;
  document_id: string | null;
  created_at: string;
  updated_at: string;
  doc_name: string | null;
  doc_deleted_at: string | null;
  pairing_name: string | null;
  pairing_client: string | null;
}

interface FileVersionRow {
  file_id: string;
  number: number | bigint;
  size: number | bigint;
  live_mind_id: string | null;
  checked_at: string | null;
  agent: string;
  created_at: string;
}

interface TargetProvenanceRow {
  id: string;
  kind: string;
  target_id: string;
  version_number: number | bigint | null;
  title: string;
  pairing_id: string;
  agent: string;
  model: string | null;
  saved_path: string | null;
  turn_id: string | null;
  updated_at: string;
  pairing_name: string | null;
  pairing_client: string | null;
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

function parseLegacyNoteChanges(raw: string): ParsedLegacyNoteChange[] {
  if (!raw || raw === "[]") return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const results: ParsedLegacyNoteChange[] = [];
    for (const each of parsed) {
      if (typeof each !== "object" || each === null) continue;
      const record = each as Record<string, unknown>;
      if (typeof record.mindId !== "string" || record.mindId === "") continue;
      const changed = typeof record.changed === "number" && record.changed > 0 ? record.changed : 0;
      const added = typeof record.added === "number" && record.added > 0 ? record.added : 0;
      const waiting = typeof record.waiting === "number" && record.waiting > 0 ? record.waiting : 0;
      const blockIds = Array.isArray(record.blockIds)
        ? record.blockIds.filter((id): id is string => typeof id === "string" && id !== "")
        : [];
      const requests = Array.isArray(record.requests)
        ? record.requests.filter((id): id is string => typeof id === "string" && id !== "")
        : [];
      results.push({
        mindId: record.mindId,
        title: typeof record.title === "string" ? record.title : "",
        created: record.created === true,
        changedCount: Math.max(0, changed + added),
        waitingCount: Math.max(0, waiting),
        firstBlockId: blockIds[0] ?? null,
        requests,
      });
    }
    return results;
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

function maxTimestamp(a: string, b: string): string {
  return a >= b ? a : b;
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
  snapshot?: Uint8Array | null;
  at?: string;
}

export interface RecordTargetOutputInput {
  kind: Exclude<AiOutputKind, "note">;
  targetId: string;
  versionNumber?: number | null;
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
  hasUncheckedText?(mindId: string): boolean;
}

/**
 * Local index of everything the User's AI made or changed: one item per Note, Canvas, Word file,
 * or handed file, each carrying its ordered versions (`1..N`). Joins live tables so renames,
 * deletions, canvas_versions, and agent_file_versions stay accurate.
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
      const snapshot = input.snapshot ?? null;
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
               snapshot = COALESCE(?, snapshot),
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
            snapshot,
            at,
            existing.id,
          ],
        );
      } else {
        db.run(
          `INSERT INTO ai_outputs
            (id, kind, target_id, title, pairing_id, agent, model, conversation_id, turn_id,
             created_note, changed_count, waiting_count, first_block_id, request_ids, snapshot,
             created_at, updated_at)
           VALUES (?, 'note', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
            snapshot,
            at,
            at,
          ],
        );
      }
      notify();
    },

    recordTargetOutput(input: RecordTargetOutputInput): void {
      const at = input.at ?? now();
      const versionNumber =
        typeof input.versionNumber === "number" && input.versionNumber > 0
          ? input.versionNumber
          : null;
      const existing =
        versionNumber !== null
          ? db.get<{ id: string }>(
              `SELECT id FROM ai_outputs
               WHERE kind = ? AND target_id = ? AND version_number = ? AND deleted_at IS NULL
               ORDER BY updated_at DESC, rowid DESC LIMIT 1`,
              [input.kind, input.targetId, BigInt(versionNumber)],
            )
          : db.get<{ id: string }>(
              `SELECT id FROM ai_outputs
               WHERE kind = ? AND target_id = ? AND version_number IS NULL AND deleted_at IS NULL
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
            (id, kind, target_id, version_number, title, pairing_id, agent, model, conversation_id,
             turn_id, saved_path, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            newId(),
            input.kind,
            input.targetId,
            versionNumber !== null ? BigInt(versionNumber) : null,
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
        `UPDATE ai_outputs SET deleted_at = ?, snapshot = NULL, updated_at = ?
         WHERE conversation_id = ? AND kind = 'note' AND deleted_at IS NULL`,
        [at, at, conversationId],
      );
      db.run(
        `UPDATE ai_outputs SET conversation_id = NULL, turn_id = NULL, updated_at = ?
         WHERE conversation_id = ? AND kind != 'note' AND deleted_at IS NULL`,
        [at, conversationId],
      );
    },

    readNoteSnapshot(versionId: string): Uint8Array | null {
      if (typeof versionId !== "string" || versionId === "") return null;
      const row = db.get<{ snapshot: Uint8Array | null }>(
        `SELECT o.snapshot
         FROM ai_outputs o
         JOIN minds m ON m.id = o.target_id AND m.deleted_at IS NULL
         WHERE o.id = ? AND o.kind = 'note' AND o.deleted_at IS NULL AND o.snapshot IS NOT NULL
         LIMIT 1`,
        [versionId],
      );
      return row?.snapshot ? Uint8Array.from(row.snapshot) : null;
    },

    notify,

    list(): AiOutput[] {
      const items: AiOutput[] = [];

      // 1. Notes: group all turns touching each mindId into one row with versions 1..N.
      const noteRows = db.all<NoteOutputRow>(
        `SELECT o.id, o.target_id, o.title, o.pairing_id, o.agent, o.model,
                o.conversation_id, o.turn_id, o.created_note, o.changed_count,
                o.waiting_count, o.first_block_id, o.request_ids,
                CASE WHEN o.snapshot IS NOT NULL THEN 1 ELSE 0 END AS has_snapshot,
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
         ORDER BY o.created_at ASC, o.rowid ASC`,
      );
      const seenTurnMind = new Set<string>();
      interface NoteGroup {
        mindId: string;
        liveMind: boolean;
        liveName: string;
        entries: { sortKey: string; seq: number; version: AiOutputVersion }[];
      }
      const noteGroups = new Map<string, NoteGroup>();
      let seq = 0;

      const addNoteEntry = (
        mindId: string,
        liveMind: boolean,
        liveName: string,
        sortKey: string,
        version: AiOutputVersion,
      ) => {
        let group = noteGroups.get(mindId);
        if (!group) {
          group = { mindId, liveMind, liveName, entries: [] };
          noteGroups.set(mindId, group);
        }
        group.entries.push({ sortKey, seq: seq++, version });
      };

      for (const row of noteRows) {
        if (row.turn_id) seenTurnMind.add(`${row.turn_id}\n${row.target_id}`);
        const liveMind = row.mind_title !== null && row.mind_deleted_at === null;
        const liveName = liveMind
          ? mindName({ title: row.mind_title ?? "", autoTitle: row.mind_auto_title ?? "" })
          : "";
        addNoteEntry(row.target_id, liveMind, liveName, row.created_at, {
          id: row.id,
          version: 1,
          name: row.title,
          createdAt: row.updated_at,
          pairingId: row.pairing_id,
          client: clientOf(row.pairing_client),
          program: programName(row.pairing_name, row.pairing_client, row.agent),
          model: row.model,
          conversation: conversationOf(
            row.conv_id,
            row.conv_title,
            row.conv_first_request,
            row.conv_mind_id,
          ),
          turnId: row.turn_id,
          note: {
            mindId: row.target_id,
            turnId: row.turn_id ?? "",
            created: row.created_note === 1,
            changedCount: row.changed_count,
            waitingCount: row.waiting_count,
            firstBlockId: row.first_block_id,
            requests: parseRequests(row.request_ids),
            hasSnapshot: row.has_snapshot === 1,
          },
        });
      }

      // Include turns from before ai_outputs existed: every Note recorded in saved note_changes
      // (including separate Notes created or edited in that turn) plus pre-178 changed_count > 0.
      const legacyTurns = db.all<LegacyTurnRow>(
        `SELECT t.id AS turn_id, t.mind_id, t.mind_title AS mind_title_snapshot,
                t.changed_count, t.note_changes, t.created_at, t.updated_at,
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
         WHERE t.deleted_at IS NULL
           AND ((t.mind_id != '' AND t.changed_count > 0)
             OR (t.note_changes != '' AND t.note_changes != '[]'))
         ORDER BY t.created_at ASC, t.rowid ASC`,
      );
      const mindStateCache = new Map<string, { liveMind: boolean; liveName: string }>();
      const liveMindState = (targetMindId: string, row: LegacyTurnRow) => {
        if (targetMindId === row.mind_id) {
          const liveMind = row.mind_title !== null && row.mind_deleted_at === null;
          return {
            liveMind,
            liveName: liveMind
              ? mindName({ title: row.mind_title ?? "", autoTitle: row.mind_auto_title ?? "" })
              : "",
          };
        }
        const cached = mindStateCache.get(targetMindId);
        if (cached) return cached;
        const found = db.get<{
          title: string | null;
          auto_title: string | null;
          deleted_at: string | null;
        }>("SELECT title, auto_title, deleted_at FROM minds WHERE id = ? LIMIT 1", [targetMindId]);
        const liveMind = found !== undefined && found.title !== null && found.deleted_at === null;
        const state = {
          liveMind,
          liveName: liveMind
            ? mindName({ title: found?.title ?? "", autoTitle: found?.auto_title ?? "" })
            : "",
        };
        mindStateCache.set(targetMindId, state);
        return state;
      };
      for (const row of legacyTurns) {
        const conversation = conversationOf(
          row.conversation_id,
          row.conv_title,
          row.conv_first_request,
          row.conv_mind_id,
        );
        const program = programName(row.pairing_name, row.pairing_client, "");
        const client = clientOf(row.pairing_client);
        const savedChanges = parseLegacyNoteChanges(row.note_changes);
        for (const change of savedChanges) {
          const seenKey = `${row.turn_id}\n${change.mindId}`;
          if (seenTurnMind.has(seenKey)) continue;
          seenTurnMind.add(seenKey);
          const { liveMind, liveName } = liveMindState(change.mindId, row);
          addNoteEntry(change.mindId, liveMind, liveName, row.created_at, {
            id: `turn:${row.turn_id}:${change.mindId}`,
            version: 1,
            name: change.title,
            createdAt: row.updated_at,
            pairingId: row.pairing_id,
            client,
            program,
            model: null,
            conversation,
            turnId: row.turn_id,
            note: {
              mindId: change.mindId,
              turnId: row.turn_id,
              created: change.created,
              changedCount: change.changedCount,
              waitingCount: change.waitingCount,
              firstBlockId: change.firstBlockId,
              requests: change.requests,
              hasSnapshot: false,
            },
          });
        }
        if (
          row.mind_id !== "" &&
          row.changed_count > 0 &&
          !seenTurnMind.has(`${row.turn_id}\n${row.mind_id}`)
        ) {
          seenTurnMind.add(`${row.turn_id}\n${row.mind_id}`);
          const { liveMind, liveName } = liveMindState(row.mind_id, row);
          addNoteEntry(row.mind_id, liveMind, liveName, row.created_at, {
            id: `turn:${row.turn_id}`,
            version: 1,
            name: row.mind_title_snapshot,
            createdAt: row.updated_at,
            pairingId: row.pairing_id,
            client,
            program,
            model: null,
            conversation,
            turnId: row.turn_id,
            note: {
              mindId: row.mind_id,
              turnId: row.turn_id,
              created: false,
              changedCount: row.changed_count,
              waitingCount: 0,
              firstBlockId: null,
              requests: [],
              hasSnapshot: false,
            },
          });
        }
      }

      for (const group of noteGroups.values()) {
        group.entries.sort((a, b) => a.sortKey.localeCompare(b.sortKey) || a.seq - b.seq);
        const versions: AiOutputVersion[] = group.entries.map((entry, index) => ({
          ...entry.version,
          version: index + 1,
        }));
        const latest = versions.at(-1);
        if (!latest?.note) continue;
        const latestConv =
          latest.conversation ??
          [...versions].reverse().find((each) => each.conversation !== null)?.conversation ??
          null;
        const latestName =
          group.liveName ||
          [...versions].reverse().find((each) => each.name.trim() !== "")?.name ||
          "";
        items.push({
          id: `note:${group.mindId}`,
          kind: "note",
          name: latestName,
          pairingId: latest.pairingId,
          client: latest.client,
          program: latest.program,
          model: latest.model,
          createdAt: latest.createdAt,
          conversation: latestConv,
          deleted: !group.liveMind,
          versions,
          note: latest.note,
        });
      }

      // Per-version provenance map for Canvases and files.
      const provenanceRows = db.all<TargetProvenanceRow>(
        `SELECT o.id, o.kind, o.target_id, o.version_number, o.title, o.pairing_id, o.agent,
                o.model, o.saved_path, o.turn_id, o.updated_at,
                p.name AS pairing_name, p.client AS pairing_client,
                c.id AS conv_id, c.title AS conv_title, c.mind_id AS conv_mind_id,
                (SELECT t0.request FROM own_ai_turns t0
                 WHERE t0.conversation_id = c.id AND t0.deleted_at IS NULL
                 ORDER BY t0.created_at ASC, t0.rowid ASC LIMIT 1) AS conv_first_request
         FROM ai_outputs o
         LEFT JOIN agent_pairings p ON p.id = o.pairing_id
         LEFT JOIN own_ai_conversations c
           ON c.id = o.conversation_id AND c.deleted_at IS NULL
         WHERE o.kind IN ('canvas', 'word', 'file') AND o.deleted_at IS NULL
         ORDER BY o.updated_at DESC, o.rowid DESC`,
      );
      const provByVersion = new Map<string, TargetProvenanceRow>();
      const provFallback = new Map<string, TargetProvenanceRow>();
      for (const prov of provenanceRows) {
        const groupKey = `${prov.kind === "canvas" ? "canvas" : "file"}:${prov.target_id}`;
        if (prov.version_number !== null) {
          const vKey = `${groupKey}:${Number(prov.version_number)}`;
          if (!provByVersion.has(vKey)) provByVersion.set(vKey, prov);
        } else if (!provFallback.has(groupKey)) {
          provFallback.set(groupKey, prov);
        }
      }

      // 2. Canvases: one row per live Canvas, versions from canvas_versions.
      const canvasRows = db.all<CanvasRow>(
        `SELECT cv.id AS canvas_id, cv.title, cv.pairing_id, cv.agent,
                cv.created_at, cv.updated_at,
                p.name AS pairing_name, p.client AS pairing_client
         FROM canvases cv
         LEFT JOIN agent_pairings p ON p.id = cv.pairing_id
         WHERE cv.deleted_at IS NULL
         ORDER BY cv.updated_at DESC, cv.rowid DESC`,
      );
      const canvasVersionRows = db.all<CanvasVersionRow>(
        `SELECT v.canvas_id, v.number, v.title, v.pairing_id, v.agent, v.created_at,
                p.name AS pairing_name, p.client AS pairing_client
         FROM canvas_versions v
         JOIN canvases cv ON cv.id = v.canvas_id AND cv.deleted_at IS NULL
         LEFT JOIN agent_pairings p ON p.id = v.pairing_id
         WHERE v.deleted_at IS NULL
         ORDER BY v.canvas_id ASC, v.number ASC`,
      );
      const canvasVersionsById = new Map<string, CanvasVersionRow[]>();
      for (const vRow of canvasVersionRows) {
        const list = canvasVersionsById.get(vRow.canvas_id);
        if (list) list.push(vRow);
        else canvasVersionsById.set(vRow.canvas_id, [vRow]);
      }

      for (const row of canvasRows) {
        const vRows = canvasVersionsById.get(row.canvas_id) ?? [];
        const fallback = provFallback.get(`canvas:${row.canvas_id}`);
        const versions: AiOutputVersion[] =
          vRows.length > 0
            ? vRows.map((vRow, index) => {
                const versionNumber = Number(vRow.number);
                const prov =
                  provByVersion.get(`canvas:${row.canvas_id}:${versionNumber}`) ??
                  (index === vRows.length - 1 ? fallback : undefined);
                const pairingId = prov?.pairing_id ?? vRow.pairing_id ?? row.pairing_id;
                const pairingName = prov?.pairing_name ?? vRow.pairing_name ?? row.pairing_name;
                const pairingClient =
                  prov?.pairing_client ?? vRow.pairing_client ?? row.pairing_client;
                const agentFallback = prov?.agent || vRow.agent || row.agent;
                return {
                  id: `canvas:${row.canvas_id}:v${versionNumber}`,
                  version: index + 1,
                  name: vRow.title || row.title,
                  createdAt: vRow.created_at,
                  pairingId,
                  client: clientOf(pairingClient),
                  program: programName(pairingName, pairingClient, agentFallback),
                  model: prov?.model ?? null,
                  conversation: prov
                    ? conversationOf(
                        prov.conv_id,
                        prov.conv_title,
                        prov.conv_first_request,
                        prov.conv_mind_id,
                      )
                    : null,
                  turnId: prov?.turn_id ?? null,
                  canvas: {
                    canvasId: row.canvas_id,
                    versionNumber,
                  },
                };
              })
            : [
                {
                  id: `canvas:${row.canvas_id}:v1`,
                  version: 1,
                  name: row.title,
                  createdAt: row.updated_at,
                  pairingId: fallback?.pairing_id ?? row.pairing_id,
                  client: clientOf(fallback?.pairing_client ?? row.pairing_client),
                  program: programName(
                    fallback?.pairing_name ?? row.pairing_name,
                    fallback?.pairing_client ?? row.pairing_client,
                    fallback?.agent || row.agent,
                  ),
                  model: fallback?.model ?? null,
                  conversation: fallback
                    ? conversationOf(
                        fallback.conv_id,
                        fallback.conv_title,
                        fallback.conv_first_request,
                        fallback.conv_mind_id,
                      )
                    : null,
                  turnId: fallback?.turn_id ?? null,
                  canvas: {
                    canvasId: row.canvas_id,
                    versionNumber: 1,
                  },
                },
              ];
        const latest = versions.at(-1);
        if (!latest?.canvas) continue;
        const latestConv =
          latest.conversation ??
          [...versions].reverse().find((each) => each.conversation !== null)?.conversation ??
          null;
        const latestModel =
          latest.model ??
          [...versions].reverse().find((each) => each.model !== null)?.model ??
          null;
        items.push({
          id: `canvas:${row.canvas_id}`,
          kind: "canvas",
          name: row.title,
          pairingId: latest.pairingId,
          client: latest.client,
          program: latest.program,
          model: latestModel,
          createdAt: maxTimestamp(row.updated_at, latest.createdAt),
          conversation: latestConv,
          deleted: false,
          versions,
          canvas: {
            canvasId: row.canvas_id,
            version: latest.canvas.versionNumber,
          },
        });
      }

      // 3. Word files (save_as_word) and handed files (hand_over_file): one row per agent_files,
      //    versions from agent_file_versions.
      const fileRows = db.all<FileRow>(
        `SELECT f.id AS file_id, f.title, f.kind AS file_kind, f.path,
                f.pairing_id, f.agent, f.document_id, f.created_at, f.updated_at,
                d.name AS doc_name, d.deleted_at AS doc_deleted_at,
                p.name AS pairing_name, p.client AS pairing_client
         FROM agent_files f
         LEFT JOIN documents d ON d.id = f.document_id
         LEFT JOIN agent_pairings p ON p.id = f.pairing_id
         WHERE f.deleted_at IS NULL
         ORDER BY f.updated_at DESC, f.rowid DESC`,
      );
      const fileVersionRows = db.all<FileVersionRow>(
        `SELECT v.file_id, v.number, v.size, cm.id AS live_mind_id, v.checked_at, v.agent, v.created_at
         FROM agent_file_versions v
         JOIN agent_files f ON f.id = v.file_id AND f.deleted_at IS NULL
         LEFT JOIN (SELECT id FROM minds WHERE deleted_at IS NULL UNION ALL SELECT 'file:' || id FROM file_checks WHERE deleted_at IS NULL) cm ON cm.id = v.mind_id
         WHERE v.deleted_at IS NULL AND v.from_disk = 0
         ORDER BY v.file_id ASC, v.number ASC`,
      );
      const fileVersionsById = new Map<string, FileVersionRow[]>();
      for (const vRow of fileVersionRows) {
        const list = fileVersionsById.get(vRow.file_id);
        if (list) list.push(vRow);
        else fileVersionsById.set(vRow.file_id, [vRow]);
      }

      for (const row of fileRows) {
        const isWord = wordItemOf(row.path) !== null;
        const kind: AiOutputKind = isWord ? "word" : "file";
        const liveDoc =
          row.document_id !== null && row.doc_name !== null && row.doc_deleted_at === null;
        const deleted = row.document_id !== null && !liveDoc;
        const fileKind = HANDED_KINDS.find((each) => each === row.file_kind) ?? "pdf";
        const displayName = liveDoc && row.doc_name ? row.doc_name : row.title;
        const vRows = fileVersionsById.get(row.file_id) ?? [];
        const fallback = provFallback.get(`file:${row.file_id}`);
        const versions: AiOutputVersion[] =
          vRows.length > 0
            ? vRows.map((vRow, index) => {
                const versionNumber = Number(vRow.number);
                const prov =
                  provByVersion.get(`file:${row.file_id}:${versionNumber}`) ??
                  (index === vRows.length - 1 ? fallback : undefined);
                const pairingId = prov?.pairing_id ?? row.pairing_id;
                const pairingName = prov?.pairing_name ?? row.pairing_name;
                const pairingClient = prov?.pairing_client ?? row.pairing_client;
                const agentFallback = prov?.agent || vRow.agent || row.agent;
                const checkMindId = vRow.live_mind_id;
                const needsCheck =
                  checkMindId !== null &&
                  vRow.checked_at === null &&
                  (options.hasUncheckedText ? options.hasUncheckedText(checkMindId) : true);
                return {
                  id: `${kind}:${row.file_id}:v${versionNumber}`,
                  version: versionNumber,
                  name: displayName,
                  createdAt: vRow.created_at,
                  pairingId,
                  client: clientOf(pairingClient),
                  program: programName(pairingName, pairingClient, agentFallback),
                  model: prov?.model ?? null,
                  conversation: prov
                    ? conversationOf(
                        prov.conv_id,
                        prov.conv_title,
                        prov.conv_first_request,
                        prov.conv_mind_id,
                      )
                    : null,
                  turnId: prov?.turn_id ?? null,
                  file: {
                    fileId: row.file_id,
                    documentId: row.document_id,
                    fileKind,
                    versionNumber,
                    size: Number(vRow.size),
                    savedPath: prov?.saved_path ?? null,
                    mindId: checkMindId,
                    needsCheck,
                  },
                };
              })
            : [
                {
                  id: `${kind}:${row.file_id}:v1`,
                  version: 1,
                  name: displayName,
                  createdAt: row.updated_at,
                  pairingId: fallback?.pairing_id ?? row.pairing_id,
                  client: clientOf(fallback?.pairing_client ?? row.pairing_client),
                  program: programName(
                    fallback?.pairing_name ?? row.pairing_name,
                    fallback?.pairing_client ?? row.pairing_client,
                    fallback?.agent || row.agent,
                  ),
                  model: fallback?.model ?? null,
                  conversation: fallback
                    ? conversationOf(
                        fallback.conv_id,
                        fallback.conv_title,
                        fallback.conv_first_request,
                        fallback.conv_mind_id,
                      )
                    : null,
                  turnId: fallback?.turn_id ?? null,
                  file: {
                    fileId: row.file_id,
                    documentId: row.document_id,
                    fileKind,
                    versionNumber: 1,
                    size: 0,
                    savedPath: fallback?.saved_path ?? null,
                    mindId: null,
                    needsCheck: false,
                  },
                },
              ];
        const latest = versions.at(-1);
        if (!latest?.file) continue;
        const latestConv =
          latest.conversation ??
          [...versions].reverse().find((each) => each.conversation !== null)?.conversation ??
          null;
        const latestModel =
          latest.model ??
          [...versions].reverse().find((each) => each.model !== null)?.model ??
          null;
        const latestSavedPath =
          latest.file.savedPath ??
          [...versions].reverse().find((each) => each.file?.savedPath)?.file?.savedPath ??
          null;
        items.push({
          id: `${kind}:${row.file_id}`,
          kind,
          name: displayName,
          pairingId: latest.pairingId,
          client: latest.client,
          program: latest.program,
          model: latestModel,
          createdAt: maxTimestamp(row.updated_at, latest.createdAt),
          conversation: latestConv,
          deleted,
          versions,
          file: {
            fileId: row.file_id,
            documentId: row.document_id,
            fileKind,
            size: latest.file.size,
            version: latest.file.versionNumber,
            savedPath: latestSavedPath,
            mindId: latest.file.mindId,
            needsCheck: latest.file.needsCheck,
          },
        });
      }

      items.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
      return items;
    },
  };
}

export type AiOutputs = ReturnType<typeof createAiOutputs>;
