import type { NoteConversationNote, NoteConversationSummary, NoteTurn } from "../../api";
import type { Database } from "../../storage";
import type * as convFiles from "../conversationFilesTurn";
import * as activeNoteConversation from "../noteActiveConversation";
import { hydrateTurnRows, type TurnRow } from "../ownAiTurnHydrate";
import {
  type EarlierReadingState,
  earlierReadingFrom,
  parseReadVersions,
  type ReadVersion,
} from "../readCoverage";
import { CONVERSATION_ENDED_COLUMN, CONVERSATION_ENDED_IN_COLUMN } from "../unseenEnd";
import { MAX_WORDS, toCheckDoc, words } from "./constants";
import type { EndRecords } from "./endRecords";
import { parseProblemDetail } from "./problemDetail";
import { parseReplyCitations } from "./replyCitations";
import type { Preflighting, Running } from "./runtimeTypes";
import type { ConversationRow, OwnAiConversationsOptions } from "./types";

export interface StoredConversationsContext {
  options: OwnAiConversationsOptions;
  db: Database;
  running: Map<string, Running>;
  preflighting: Map<string, Preflighting>;
  chosenModes: Map<string, string>;
  pendingModes: Map<string, Map<string, string>>;
  asEnded: EndRecords["asEnded"];
  readonly typing: ReturnType<typeof convFiles.createConversationFilesTyping>;
  readonly heldIds: (conversationId: string) => string[];
}

export function createStoredConversations(ctx: StoredConversationsContext) {
  const { options, db, running, preflighting, chosenModes, pendingModes } = ctx;

  const conversationById = (conversationId: string) =>
    db.get<ConversationRow>(
      `SELECT id, mind_id, pairing_id, session_id, title, renewed, anew, chosen_mode
       FROM own_ai_conversations
       WHERE id = ? AND deleted_at IS NULL`,
      [conversationId],
    ) ?? null;

  const saveConversationMode = (conversationId: string, mode: string | null): void => {
    db.run(
      `UPDATE own_ai_conversations
       SET chosen_mode = ?, updated_at = ?
       WHERE id = ? AND deleted_at IS NULL`,
      [mode, options.now(), conversationId],
    );
  };

  const latestConversationId = (mindId: string, pairingId?: string): string | null =>
    activeNoteConversation.latestFor(db, mindId, pairingId);

  const touchNote = (conversationId: string, mindId: string, mindTitle: string, at: string) => {
    if (mindId === "") return;
    db.run(
      `INSERT INTO own_ai_conversation_notes
         (id, conversation_id, mind_id, mind_title, touched_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (conversation_id, mind_id) WHERE deleted_at IS NULL
       DO UPDATE SET
         mind_title = excluded.mind_title,
         touched_at = excluded.touched_at,
         updated_at = excluded.updated_at`,
      [options.newId(), conversationId, mindId, mindTitle, at, at, at],
    );
    db.run("UPDATE own_ai_conversations SET updated_at = ? WHERE id = ? AND deleted_at IS NULL", [
      at,
      conversationId,
    ]);
  };

  /** Whether the conversation had a request before this one: its agent then holds it to resume. */
  const hasEarlierTurns = (conversationId: string, turnId: string) =>
    db.get<{ found: number }>(
      `SELECT 1 AS found FROM own_ai_turns
       WHERE conversation_id = ? AND id != ? AND deleted_at IS NULL LIMIT 1`,
      [conversationId, turnId],
    ) !== undefined;

  const createConversation = (mindId: string, pairingId: string): ConversationRow => {
    const at = options.now();
    const row: ConversationRow = {
      id: ctx.typing.takeReserved(mindId) ?? options.newId(),
      mind_id: mindId,
      pairing_id: pairingId,
      session_id: options.newId(),
      title: null,
      renewed: 0,
      // Stays 1 until Claude Code actually begins the session, so a Stop before that lets the next
      // turn start fresh without triggering a lost-conversation retry (#3765, #3731).
      anew: 1,
      chosen_mode: null,
    };
    db.run(
      `INSERT INTO own_ai_conversations (id, mind_id, pairing_id, session_id, anew, created_at, updated_at)
       VALUES (?, ?, ?, ?, 1, ?, ?)`,
      [row.id, mindId, pairingId, row.session_id, at, at],
    );
    return row;
  };

  const earlierReadingOf = (
    conversationId: string,
    beforeTurnId: string,
    fromTurnId: string | null,
  ): EarlierReadingState => {
    const rows = db.all<{ id: string; read_versions: string; compacted: number }>(
      `SELECT id, read_versions, compacted
       FROM own_ai_turns
       WHERE conversation_id = ? AND deleted_at IS NULL
       ORDER BY COALESCE(started_at, created_at), rowid`,
      [conversationId],
    );
    let active = fromTurnId === null;
    const versionsByTurn: ReadVersion[][] = [];
    for (const row of rows) {
      if (row.id === beforeTurnId) break;
      if (!active) {
        if (row.id === fromTurnId) active = true;
        else continue;
      }
      if (row.compacted === 1) versionsByTurn.length = 0;
      const versions = parseReadVersions(row.read_versions);
      if (versions.length > 0) versionsByTurn.push(versions);
    }
    return earlierReadingFrom(versionsByTurn);
  };

  const hydrateTurns = (
    rows: readonly TurnRow[],
    pairingIdByConversation: ReadonlyMap<string, string>,
  ): NoteTurn[] =>
    hydrateTurnRows(
      {
        db,
        log: options.log,
        maxWords: MAX_WORDS,
        noteStatus: options.noteStatus,
        ...(options.citationsOf && { citationsOf: options.citationsOf }),
        ...(options.mindBlocks && { mindBlocks: options.mindBlocks }),
        ...(options.liveDocuments && { liveDocuments: options.liveDocuments }),
        ...(options.agentClient && { agentClient: options.agentClient }),
        agentName: options.agentName,
        heldTurnIds: ctx.heldIds,
        activeQuestions: (conversationId, turnId) => {
          const now = running.get(conversationId);
          return now?.live.turnId() === turnId ? now.live.questions() : [];
        },
        parseReplyCitations: (raw) => parseReplyCitations(raw, options.log),
        parseProblemDetail: (raw) => parseProblemDetail(raw, options.log),
        toCheckDoc,
      },
      rows.map(ctx.asEnded),
      pairingIdByConversation,
    );

  return {
    conversationById,
    saveConversationMode,
    latestConversationId,
    touchNote,
    hasEarlierTurns,
    createConversation,
    earlierReadingOf,
    hydrateTurns,
    modeFor: (conversationId: string, pairingId: string, mindId?: string) =>
      conversationId === ""
        ? mindId
          ? pendingModes.get(mindId)?.get(pairingId)
          : undefined
        : (chosenModes.get(conversationId) ??
          conversationById(conversationId)?.chosen_mode ??
          undefined),
    /** The conversation's turns, as IncarnaMind keeps them, oldest first. */
    turns(conversationId: string): NoteTurn[] {
      const conversation = conversationById(conversationId);
      if (!conversation) return [];
      const rows = db.all<TurnRow>(
        `SELECT id, conversation_id, mind_id, mind_title, request, selection, reply, reply_citations, check_doc, outcome, problem, problem_detail, result_meta, seen_at, mode, purpose, request_payload, model, changed_count, note_changes, ended_at_ask, steps, worked_ms, reading, created_at, updated_at
         FROM own_ai_turns WHERE conversation_id = ? AND deleted_at IS NULL
         ORDER BY created_at, rowid`,
        [conversation.id],
      );
      return hydrateTurns(rows, new Map([[conversation.id, conversation.pairing_id]]));
    },
    /** All turns asked from `mindId` across live conversations, oldest first (#3731). */
    turnsForMind(mindId: string): NoteTurn[] {
      const rows = db.all<TurnRow & { pairing_id: string }>(
        `SELECT t.id, t.conversation_id, t.mind_id, t.mind_title, t.request, t.selection, t.reply, t.reply_citations, t.check_doc, t.outcome, t.problem, t.problem_detail, t.result_meta, t.seen_at, t.mode, t.purpose, t.request_payload, t.model, t.changed_count, t.note_changes, t.ended_at_ask, t.steps, t.worked_ms, t.reading, t.created_at, t.updated_at, c.pairing_id
         FROM own_ai_turns t
         JOIN own_ai_conversations c ON c.id = t.conversation_id AND c.deleted_at IS NULL
         WHERE t.mind_id = ? AND t.deleted_at IS NULL
         ORDER BY t.created_at, t.rowid`,
        [mindId],
      );
      const pairings = new Map(rows.map((row) => [row.conversation_id, row.pairing_id]));
      return hydrateTurns(rows, pairings);
    },
    /** Every live conversation that has at least one turn, newest first (#3731). */
    list(): NoteConversationSummary[] {
      const rows = db.all<{
        id: string;
        pairing_id: string;
        title: string | null;
        first_request: string;
        last_at: string;
        ended: "landed" | "failed" | null;
        ended_in: string | null;
      }>(
        `SELECT c.id, c.pairing_id, c.title,
                (SELECT t1.request FROM own_ai_turns t1
                 WHERE t1.conversation_id = c.id AND t1.deleted_at IS NULL
                 ORDER BY t1.created_at ASC, t1.rowid ASC LIMIT 1) AS first_request,
                ${CONVERSATION_ENDED_COLUMN} AS ended,
                ${CONVERSATION_ENDED_IN_COLUMN} AS ended_in,
                MAX(t.created_at) AS last_at
         FROM own_ai_conversations c
         JOIN own_ai_turns t ON t.conversation_id = c.id AND t.deleted_at IS NULL
         WHERE c.deleted_at IS NULL
         GROUP BY c.id
         ORDER BY last_at DESC, c.updated_at DESC, MAX(t.rowid) DESC, c.rowid DESC`,
      );
      if (rows.length === 0) return [];
      const statusOf = options.noteStatus();
      const ids = rows.map((row) => row.id);
      const notesByConversation = new Map<string, NoteConversationNote[]>();
      for (const each of db.all<{
        conversation_id: string;
        mind_id: string;
        mind_title: string;
      }>(
        `SELECT conversation_id, mind_id, mind_title
         FROM own_ai_conversation_notes
         WHERE conversation_id IN (SELECT value FROM json_each(?)) AND deleted_at IS NULL
         ORDER BY touched_at DESC, rowid DESC`,
        [JSON.stringify(ids)],
      )) {
        const note = statusOf(each.mind_id, each.mind_title);
        const list = notesByConversation.get(each.conversation_id) ?? [];
        list.push({ mindId: each.mind_id, title: note.title, deleted: note.deleted });
        notesByConversation.set(each.conversation_id, list);
      }
      return rows.map((row) => {
        const client = options.agentClient?.(row.pairing_id) ?? null;
        return {
          id: row.id,
          pairingId: row.pairing_id,
          agent: options.agentName(row.pairing_id),
          ...(client !== null && { client }),
          title: row.title,
          firstRequest: row.first_request ?? "",
          notes: notesByConversation.get(row.id) ?? [],
          updatedAt: row.last_at,
          running: running.has(row.id) || preflighting.has(row.id),
          ...(row.ended !== null &&
            row.ended_in !== null && { ended: row.ended, endedIn: row.ended_in }),
        };
      });
    },
    /** Sets the conversation's user-chosen name; a blank name changes nothing (#3731). */
    rename(conversationId: string, title: string): void {
      const cleaned = words(title, 200);
      if (cleaned === "") return;
      db.run(
        "UPDATE own_ai_conversations SET title = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL",
        [cleaned, options.now(), conversationId],
      );
      options.changed?.(conversationId);
    },
  };
}
