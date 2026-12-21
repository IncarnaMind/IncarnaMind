import type * as Y from "yjs";
import type { Logger } from "../adapters";
import type {
  AgentClientId,
  NoteAction,
  NoteCitation,
  NoteQuestion,
  NoteTurn,
  NoteTurnChange,
  NoteTurnLimit,
  NoteTurnProblem,
} from "../api";
import type { Database } from "../storage";
import { extractCitationTokens } from "./inlineCitations";
import * as noteAskPayload from "./noteAskPayload";
import * as noteAskPurpose from "./noteAskPurpose";
import { hydrateClosedOurTool } from "./ourToolAskTarget";
import { hydrateNoteChangeCard, refreshReadingNames } from "./ownAiTurnHydrateParts";
import { parseNoteChanges } from "./ownAiTurnPersist";
import { parseTurnSteps } from "./persistedSteps";
import { type LiveDocumentLookup, parseTurnReading } from "./readCoverage";

export interface TurnRow {
  id: string;
  conversation_id: string;
  mind_id: string;
  mind_title: string;
  request: string;
  selection: string;
  reply: string;
  reply_citations: string;
  check_doc: Uint8Array | null;
  outcome: NoteTurn["outcome"];
  problem: string | null;
  problem_detail: string | null;
  result_meta: string | null;
  seen_at: string | null;
  mode: string | null;
  purpose: string | null;
  request_payload?: string | null;
  model: string | null;
  changed_count: number;
  note_changes: string;
  ended_at_ask: number;
  steps: string;
  worked_ms: number | null;
  reading: string | null;
  created_at: string;
  updated_at: string;
}

export interface HydrateTurnsDeps {
  db: Database;
  log: Logger;
  maxWords: number;
  noteStatus(): (mindId: string, fallback: string) => { title: string; deleted: boolean };
  citationsOf?(
    pairingId: string,
    tokens: readonly string[],
    stored?: ReadonlyMap<string, NoteCitation>,
    mindId?: string,
  ): NoteCitation[];
  mindBlocks?<T>(mindId: string, look: (blocks: Y.XmlFragment) => T): T;
  liveDocuments?(
    pairingId: string,
    mindId: string,
    documentIds: readonly string[],
  ): LiveDocumentLookup;
  agentClient?(pairingId: string): AgentClientId | null;
  agentName(pairingId: string): string;
  heldTurnIds(conversationId: string): readonly string[];
  activeQuestions(conversationId: string, turnId: string): NoteQuestion[];
  parseReplyCitations?(raw: string): NoteCitation[];
  parseProblemDetail(raw: string | null): {
    agent?: string;
    client?: AgentClientId;
    limit?: NoteTurnLimit;
    versions?: { found: string; lowest: string };
  };
  toCheckDoc(raw: Uint8Array | null | undefined): Uint8Array | null;
}

const isFinished = (outcome: NoteTurn["outcome"]) =>
  outcome === "landed" || outcome === "stopped" || outcome === "failed";

/** Hydrates stored `own_ai_turns` rows into UI-ready `NoteTurn` objects (#3731, #822). */
export function hydrateTurnRows(
  deps: HydrateTurnsDeps,
  rows: readonly TurnRow[],
  pairingIdByConversation: ReadonlyMap<string, string>,
): NoteTurn[] {
  if (rows.length === 0) return [];
  const statusOf = deps.noteStatus();
  const turnIds = rows.map((row) => row.id);
  const closed = new Map<string, NoteAction[]>();
  for (const each of deps.db.all<{
    turn_id: string;
    kind: NoteAction["kind"];
    value: string;
    server: string | null;
    our_tool: string | null;
  }>(
    `SELECT q.turn_id, q.kind, q.value, q.server, q.our_tool FROM own_ai_questions q
     WHERE q.turn_id IN (${turnIds.map(() => "?").join(", ")})
       AND q.answer = 'closed' AND q.deleted_at IS NULL
     ORDER BY q.created_at, q.rowid`,
    turnIds,
  )) {
    const ourTool = hydrateClosedOurTool(each.our_tool, statusOf);
    const action: NoteAction = {
      kind: each.kind,
      value: each.value,
      ...(each.server !== null && { server: each.server }),
      ...(ourTool !== undefined && { ourTool }),
    };
    closed.set(each.turn_id, [...(closed.get(each.turn_id) ?? []), action]);
  }
  const foundByScope = new Map<string, Map<string, NoteCitation>>();
  const scopeKey = (pairingId: string, mindId: string) => `${pairingId}\0${mindId}`;
  const groups = new Map<string, { pairingId: string; mindId: string; rows: TurnRow[] }>();
  for (const row of rows) {
    if (!row.reply.includes("[cite:") && (!row.reply_citations || row.reply_citations === "[]")) {
      continue;
    }
    const pairingId = pairingIdByConversation.get(row.conversation_id) ?? "";
    const key = scopeKey(pairingId, row.mind_id);
    let group = groups.get(key);
    if (!group) {
      group = { pairingId, mindId: row.mind_id, rows: [] };
      groups.set(key, group);
    }
    group.rows.push(row);
  }
  for (const [key, group] of groups) {
    if (!deps.citationsOf) {
      foundByScope.set(key, new Map());
      continue;
    }
    const stored = new Map<string, NoteCitation>();
    for (const row of group.rows) {
      for (const each of deps.parseReplyCitations?.(row.reply_citations) ?? []) {
        stored.set(each.token, each);
      }
    }
    const tokens = [...new Set(group.rows.flatMap((row) => extractCitationTokens(row.reply)))];
    const hydrated =
      tokens.length > 0
        ? deps.citationsOf(
            group.pairingId,
            tokens,
            stored.size > 0 ? stored : undefined,
            group.mindId || undefined,
          )
        : [];
    foundByScope.set(key, new Map(hydrated.map((cited) => [cited.token, cited])));
  }
  const holding = new Set<string>();
  for (const row of rows) {
    if (row.outcome !== "waiting") continue;
    for (const id of deps.heldTurnIds(row.conversation_id)) holding.add(id);
  }
  const parsedByTurn = new Map<string, NoteTurnChange[]>();
  const legacyRowsByConv = new Map<string, TurnRow[]>();
  for (const row of rows) {
    const parsed = parseNoteChanges(row.note_changes, deps.log);
    parsedByTurn.set(row.id, parsed);
    if (parsed.length === 0 && isFinished(row.outcome)) {
      const list = legacyRowsByConv.get(row.conversation_id) ?? [];
      list.push(row);
      legacyRowsByConv.set(row.conversation_id, list);
    }
  }
  const emptyChange = (mindId: string, title: string, changed: number): NoteTurnChange => ({
    mindId,
    title,
    changed,
    added: 0,
    removed: 0,
    tablesAdded: 0,
    tablesRemoved: 0,
    waiting: 0,
    requests: [],
    blockIds: [],
  });
  const derivedByTurn = new Map<string, NoteTurnChange[]>();
  if (legacyRowsByConv.size > 0) {
    const candidateConvIds = [...legacyRowsByConv.entries()]
      .filter(([, turns]) => turns.length === 1)
      .map(([convId]) => convId);
    if (candidateConvIds.length > 0) {
      const singleTurnConvs = new Set<string>();
      for (const row of deps.db.all<{ conversation_id: string; count: number }>(
        `SELECT conversation_id, COUNT(*) AS count
         FROM own_ai_turns
         WHERE conversation_id IN (${candidateConvIds.map(() => "?").join(", ")})
           AND deleted_at IS NULL
         GROUP BY conversation_id`,
        candidateConvIds,
      )) {
        if (row.count === 1) singleTurnConvs.add(row.conversation_id);
      }
      if (singleTurnConvs.size > 0) {
        const singleIds = [...singleTurnConvs];
        for (const each of deps.db.all<{
          conversation_id: string;
          mind_id: string;
          mind_title: string;
        }>(
          `SELECT conversation_id, mind_id, mind_title
           FROM own_ai_conversation_notes
           WHERE conversation_id IN (${singleIds.map(() => "?").join(", ")})
             AND deleted_at IS NULL
           ORDER BY touched_at, rowid`,
          singleIds,
        )) {
          const singleTurn = legacyRowsByConv.get(each.conversation_id)?.[0];
          if (!singleTurn || each.mind_id === "" || each.mind_id === singleTurn.mind_id) continue;
          const noteInfo = statusOf(each.mind_id, each.mind_title);
          const list = derivedByTurn.get(singleTurn.id) ?? [];
          if (list.some((card) => card.mindId === each.mind_id)) continue;
          list.push(emptyChange(each.mind_id, noteInfo.title, 0));
          derivedByTurn.set(singleTurn.id, list);
        }
      }
    }
  }
  const hydrateCard = (card: NoteTurnChange): NoteTurnChange =>
    hydrateNoteChangeCard(card, statusOf, deps.mindBlocks);
  return rows.map((row) => {
    const pairingId = pairingIdByConversation.get(row.conversation_id) ?? "";
    const found = foundByScope.get(scopeKey(pairingId, row.mind_id));
    const note = statusOf(row.mind_id, row.mind_title);
    const steps = parseTurnSteps(row.steps);
    const reading = refreshReadingNames(
      parseTurnReading(row.reading),
      deps.liveDocuments,
      pairingId,
      row.mind_id,
    );
    const detail = deps.parseProblemDetail(row.problem_detail);
    const storedPurpose = noteAskPurpose.parseStoredNoteRequestPurpose(row.purpose);
    const client = detail.client ?? deps.agentClient?.(pairingId) ?? undefined;
    const agent = detail.agent ?? (pairingId ? deps.agentName(pairingId) : undefined);
    const parsed = parsedByTurn.get(row.id) ?? [];
    const derived = derivedByTurn.get(row.id);
    const noteChanges =
      parsed.length > 0
        ? parsed.map(hydrateCard)
        : derived && derived.length > 0
          ? row.changed_count > 0 &&
            row.mind_id !== "" &&
            !derived.some((each) => each.mindId === row.mind_id)
            ? [emptyChange(row.mind_id, note.title, row.changed_count), ...derived]
            : derived
          : undefined;
    return {
      id: row.id,
      mindId: row.mind_id,
      mindTitle: note.title,
      mindDeleted: note.deleted,
      request: row.request,
      quote: row.selection,
      reply: row.reply,
      outcome: row.outcome === "waiting" && holding.has(row.id) ? "held" : row.outcome,
      problem: (row.problem as NoteTurnProblem | null) ?? null,
      at: row.created_at,
      citations: found
        ? extractCitationTokens(row.reply).flatMap((token) => {
            const cited = found.get(token);
            return cited ? [cited] : [];
          })
        : [],
      checkDoc: deps.toCheckDoc(row.check_doc),
      questions: row.outcome === "working" ? deps.activeQuestions(row.conversation_id, row.id) : [],
      closed: closed.get(row.id) ?? [],
      mode: row.mode,
      changedCount: row.changed_count,
      ...(steps.length > 0 && { steps }),
      ...(row.worked_ms !== null && { workedMs: row.worked_ms }),
      ...(reading !== null && { reading }),
      ...(noteChanges && { noteChanges }),
      ...(row.ended_at_ask === 1 && { endedAtAsk: true }),
      ...(pairingId && { pairingId }),
      ...(client && { client }),
      ...(agent && { agent }),
      ...(row.model !== null && { model: row.model }),
      ...(detail.limit && { limit: detail.limit }),
      ...(detail.versions && { versions: detail.versions }),
      ...(storedPurpose && { purpose: storedPurpose }),
      ...noteAskPayload.payloadFieldsOf(
        row.request_payload,
        deps.maxWords,
        deps.log,
        row.request,
        row.id,
      ),
      seenAt: row.seen_at,
    };
  });
}
