import { replyCheckable } from "../../../shared/noteAsk";
import type { NoteCitation, NoteTurnEvent, NoteTurnProblem, NoteUnseenTurn } from "../../api";
import type { Database } from "../../storage";
import * as noteAskPayload from "../noteAskPayload";
import * as noteAskPurpose from "../noteAskPurpose";
import type { TurnRow } from "../ownAiTurnHydrate";
import { parseResultMeta } from "../ownAiTurnPersist";
import { parseTurnSteps } from "../persistedSteps";
import { unseenEndedWhere } from "../unseenEnd";
import { MAX_WORDS, toCheckDoc } from "./constants";
import { parseProblemDetail } from "./problemDetail";
import { parseReplyCitations, tokensOfReply } from "./replyCitations";
import type { OwnAiConversationsOptions } from "./types";

export interface StoredTurnsContext {
  options: OwnAiConversationsOptions;
  db: Database;
  lastEnded: Map<string, NoteTurnEvent>;
  readonly tellEndAgain: (again: NoteTurnEvent) => void;
}

export function createStoredTurns(ctx: StoredTurnsContext) {
  const { options, db, lastEnded } = ctx;

  return {
    unseenTurns(): NoteUnseenTurn[] {
      const rows = db.all<TurnRow & { pairing_id: string }>(
        `SELECT t.id, t.conversation_id, t.mind_id, t.mind_title, t.request, t.selection, t.purpose,
                t.request_payload, t.reply, t.reply_citations, t.check_doc, t.outcome, t.problem,
                t.problem_detail, t.result_meta, t.seen_at, t.mode, t.changed_count, t.ended_at_ask,
                t.created_at, c.pairing_id
         FROM own_ai_turns t
         JOIN own_ai_conversations c ON c.id = t.conversation_id AND c.deleted_at IS NULL
         WHERE ${unseenEndedWhere("t")}
         ORDER BY t.updated_at DESC, t.rowid DESC`,
      );
      if (rows.length === 0) return [];
      const statusOf = options.noteStatus();
      const seenMinds = new Set<string>();
      const out: NoteUnseenTurn[] = [];
      for (const row of rows) {
        if (seenMinds.has(row.mind_id)) continue;
        const note = statusOf(row.mind_id, row.mind_title);
        if (note.deleted) continue;
        seenMinds.add(row.mind_id);
        const detail = parseProblemDetail(row.problem_detail, options.log);
        const meta = parseResultMeta(row.result_meta, options.log);
        const client = detail.client ?? options.agentClient?.(row.pairing_id) ?? undefined;
        const agent = detail.agent ?? options.agentName(row.pairing_id);
        const made = (meta.made ?? []).map((each) => ({
          mindId: each.mindId,
          title: statusOf(each.mindId, each.title).title || each.title,
        }));
        const waiting = (meta.waiting ?? []).map((each) => ({
          mindId: each.mindId,
          title: statusOf(each.mindId, each.title).title || each.title,
          count: each.count,
        }));
        const state: NoteUnseenTurn["state"] =
          row.outcome === "landed" ? "landed" : row.outcome === "stopped" ? "stopped" : "failed";
        const purpose = noteAskPurpose.parseStoredNoteRequestPurpose(row.purpose);
        out.push({
          conversationId: row.conversation_id,
          turnId: row.id,
          mindId: row.mind_id,
          mindTitle: note.title,
          pairingId: row.pairing_id,
          agent,
          ...(client && { client }),
          state,
          request: row.request,
          quote: row.selection,
          ...(purpose && { purpose }),
          ...noteAskPayload.payloadFieldsOf(
            row.request_payload,
            MAX_WORDS,
            options.log,
            row.request,
            row.id,
          ),
          reply: row.reply,
          ...(meta.newest !== undefined && { newest: meta.newest }),
          problem: (row.problem as NoteTurnProblem | null) ?? null,
          ...(detail.limit && { limit: detail.limit }),
          ...(detail.versions && { versions: detail.versions }),
          changed: row.changed_count,
          waiting,
          made,
          ...(row.ended_at_ask === 1 && { endedAtAsk: true }),
          at: row.created_at,
        });
      }
      return out;
    },

    markSeen(target: { mindId?: string; turnId?: string; conversationId?: string }): void {
      if (options.lifetime.aborted) return;
      const [column, value] = target.turnId
        ? ["id", target.turnId]
        : target.conversationId
          ? ["conversation_id", target.conversationId]
          : ["mind_id", target.mindId];
      if (!value) return;
      const at = options.now();
      const which = `${column} = ? AND deleted_at IS NULL AND seen_at IS NULL
               AND outcome IN ('landed', 'stopped', 'failed', 'unsent')`;
      const found =
        db.get<{ found: number }>(`SELECT 1 AS found FROM own_ai_turns WHERE ${which} LIMIT 1`, [
          value,
        ]) !== undefined;
      if (!found) return;
      db.run(`UPDATE own_ai_turns SET seen_at = ?, updated_at = ? WHERE ${which}`, [at, at, value]);
      options.changed?.();
    },

    /**
     * Lightweight lookup of the Note a turn `turnForCheck` gives was asked in, with no Citation
     * check (#3889): a turn kept when the run's limit stopped its background work too (#3976).
     */
    mindIdOfTurn(turnId: string): string | null {
      const row = db.get<{ mind_id: string }>(
        `SELECT t.mind_id
         FROM own_ai_turns t
         JOIN own_ai_conversations c ON c.id = t.conversation_id AND c.deleted_at IS NULL
         WHERE t.id = ? AND t.deleted_at IS NULL
           AND (t.outcome = 'landed' OR (t.outcome = 'failed' AND t.problem = 'background-stopped'))`,
        [turnId],
      );
      return row?.mind_id || null;
    },

    /** One landed turn for checking its reply through the Note check engine (#3889). */
    turnForCheck(turnId: string): {
      turnId: string;
      conversationId: string;
      mindId: string;
      pairingId: string;
      reply: string;
      citations: NoteCitation[];
      checkDoc: Uint8Array | null;
    } | null {
      const row = db.get<
        Pick<
          TurnRow,
          | "id"
          | "conversation_id"
          | "mind_id"
          | "reply"
          | "reply_citations"
          | "check_doc"
          | "outcome"
          | "problem"
          | "steps"
        > & { pairing_id: string }
      >(
        `SELECT t.id, t.conversation_id, t.mind_id, t.reply, t.reply_citations, t.check_doc,
                t.outcome, t.problem, t.steps, c.pairing_id
         FROM own_ai_turns t
         JOIN own_ai_conversations c ON c.id = t.conversation_id AND c.deleted_at IS NULL
         WHERE t.id = ? AND t.deleted_at IS NULL`,
        [turnId],
      );
      if (row === undefined || !replyCheckable({ ...row, steps: parseTurnSteps(row.steps) })) {
        return null;
      }
      const tokens = tokensOfReply(row.reply);
      const stored =
        tokens.length > 0 && options.citationsOf
          ? new Map(
              parseReplyCitations(row.reply_citations, options.log).map((each) => [
                each.token,
                each,
              ]),
            )
          : new Map<string, NoteCitation>();
      const live =
        tokens.length > 0 && options.citationsOf
          ? options.citationsOf(
              row.pairing_id,
              tokens,
              stored.size > 0 ? stored : undefined,
              row.mind_id || undefined,
            )
          : [];
      const byToken = new Map(live.map((each) => [each.token, each]));
      return {
        turnId: row.id,
        conversationId: row.conversation_id,
        mindId: row.mind_id,
        pairingId: row.pairing_id,
        reply: row.reply,
        citations: tokens.flatMap((token) => {
          const old = stored.get(token);
          const id = old?.citation.documentId;
          const cited =
            byToken.get(token) ??
            (id && options.walledCitationForCheck?.(row.mind_id, id) ? old : undefined);
          return cited ? [cited] : [];
        }),
        checkDoc: toCheckDoc(row.check_doc),
      };
    },

    /** Persists the reply's Yjs check document after marks or check settings are written (#3889). */
    saveCheckDoc(turnId: string, bytes: Uint8Array): void {
      const row = db.get<{ conversation_id: string }>(
        "SELECT conversation_id FROM own_ai_turns WHERE id = ? AND deleted_at IS NULL",
        [turnId],
      );
      if (!row) return;
      db.run(
        "UPDATE own_ai_turns SET check_doc = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL",
        [bytes, options.now(), turnId],
      );
      const last = lastEnded.get(row.conversation_id);
      if (last && last.turnId === turnId)
        ctx.tellEndAgain({ ...last, checkDoc: new Uint8Array(bytes) });
      options.changed?.(row.conversation_id);
    },
  };
}
