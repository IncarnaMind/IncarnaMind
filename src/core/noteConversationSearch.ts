/**
 * The words said in Notes' conversations with the User's own AI, for ⌘K's "In your conversations"
 * (#5129): each turn's request and reply as the conversation shows them, in a keyword index
 * segmented as Passages' are. It is the User's own search only: no AI's tool reads this index.
 *
 * The database itself takes a turn out as it is deleted, and marks one whose words changed as
 * unread (migration 213). Unread turns are read in the background after the core starts, and the
 * newest of them before each search, so what was just said is found.
 */
import { plainText } from "../shared/plainText";
import { stripRawHandlesFromReply } from "./agents/conversationFilesPrompt";
import type { NoteConversationMatch, NoteConversationSummary } from "./api";
import { keywordText } from "./documents/keywords";
import { InvalidInputError } from "./errors";
import type { Database } from "./storage";
import { excerptOf, findTerms, holdsNumbers, searchTerms, termQuery } from "./wordSearch";

/** How long the background walk reads before it lets the core answer requests again. */
const WALK_SLICE_MS = 10;
/** How long a search may read before it looks, when the walk hasn't got to every turn yet. */
const READ_BEFORE_SEARCH_MS = 50;
const READ_AT_ONCE = 20;
const MOST = 100;

const IN = "IN (SELECT value FROM json_each(?))";

interface Said {
  request: string;
  reply: string;
}

const requestShown = (turn: Said) => turn.request.replace(/\s+/g, " ").trim();
const replyShown = (turn: Said) => plainText(stripRawHandlesFromReply(turn.reply, true));

export function createNoteConversationSearch(options: {
  db: Database;
  /** The conversations the sidebar lists, newest first. */
  conversations(): NoteConversationSummary[];
  reportError(error: unknown): void;
}) {
  const { db } = options;
  let walking: ReturnType<typeof setTimeout> | undefined;

  /** Reads unread turns, the newest first, until `ms` have passed; whether any is left. */
  const readFor = (ms: number): boolean => {
    const until = performance.now() + ms;
    for (;;) {
      const rows = db.all<Said & { seq: number }>(
        `SELECT w.seq, t.request, t.reply
         FROM own_ai_turn_words w JOIN own_ai_turns t ON t.id = w.turn_id
         WHERE w.is_read = 0 ORDER BY w.seq DESC LIMIT ?`,
        [BigInt(READ_AT_ONCE)],
      );
      if (rows.length === 0) return false;
      db.transaction(() => {
        for (const row of rows) {
          const words = keywordText(`${requestShown(row)}\n${replyShown(row)}`);
          if (words !== "") {
            db.run("INSERT INTO own_ai_turns_fts (rowid, text) VALUES (?, ?)", [
              BigInt(row.seq),
              words,
            ]);
          }
          db.run("UPDATE own_ai_turn_words SET is_read = 1 WHERE seq = ?", [BigInt(row.seq)]);
          if (performance.now() >= until) break;
        }
      });
      if (performance.now() >= until) return true;
    }
  };

  const walk = () => {
    walking = undefined;
    try {
      if (!readFor(WALK_SLICE_MS)) return;
    } catch (error) {
      options.reportError(error);
      return;
    }
    walking = setTimeout(walk, 0);
    walking.unref?.();
  };

  const saidIn = (turnIds: readonly string[]) =>
    db.all<Said & { id: string; conversation_id: string }>(
      `SELECT id, conversation_id, request, reply FROM own_ai_turns
       WHERE id ${IN} AND deleted_at IS NULL ORDER BY created_at, rowid`,
      [JSON.stringify(turnIds)],
    );

  /** The turns that hold a term: turn id to its conversation's. */
  const turnsWith = (term: readonly string[]): Map<string, string> => {
    const rows = db.all<{ id: string; conversation_id: string }>(
      `SELECT t.id, t.conversation_id FROM own_ai_turns_fts
       JOIN own_ai_turn_words w ON w.seq = own_ai_turns_fts.rowid
       JOIN own_ai_turns t ON t.id = w.turn_id
       WHERE own_ai_turns_fts MATCH ?`,
      [termQuery(term)],
    );
    const found = new Map(rows.map((row) => [row.id, row.conversation_id]));
    if (/^\d/.test(term[0] ?? "")) {
      for (const turn of saidIn([...found.keys()])) {
        if (!holdsNumbers(`${requestShown(turn)}\n${replyShown(turn)}`, [term])) {
          found.delete(turn.id);
        }
      }
    }
    return found;
  };

  /** The turn of each conversation that holds the most of the terms, the first said of those. */
  const bestTurns = (
    held: readonly ReadonlyMap<string, string>[],
    conversationIds: readonly string[],
  ): string[] => {
    const best = new Map<string, { id: string; terms: number }>();
    for (const turn of db.all<{ id: string; conversation_id: string }>(
      `SELECT id, conversation_id FROM own_ai_turns
       WHERE conversation_id ${IN} AND deleted_at IS NULL ORDER BY created_at, rowid`,
      [JSON.stringify(conversationIds)],
    )) {
      const terms = held.filter((turns) => turns.has(turn.id)).length;
      if (terms > (best.get(turn.conversation_id)?.terms ?? 0)) {
        best.set(turn.conversation_id, { id: turn.id, terms });
      }
    }
    return [...best.values()].map((turn) => turn.id);
  };

  return {
    /** Starts the background walk, off the start-up path. */
    start(): void {
      walking = setTimeout(walk, 0);
      walking.unref?.();
    },

    /** See `CoreApi.searchNoteConversations`. */
    search(query: unknown): NoteConversationMatch[] {
      if (typeof query !== "string") throw new InvalidInputError({ key: "error.search.query" });
      const terms = searchTerms(query);
      if (terms.length === 0) return [];
      readFor(READ_BEFORE_SEARCH_MS);
      const held = terms.map(turnsWith);
      const heldIn = held.map((turns) => new Set(turns.values()));
      const found = options
        .conversations()
        .filter(
          (each) =>
            each.notes.some((note) => !note.deleted) &&
            terms.every(
              (term, at) =>
                heldIn[at]?.has(each.id) || findTerms(each.title ?? "", [term]).length > 0,
            ),
        )
        .slice(0, MOST);
      const said = new Map(
        saidIn(
          bestTurns(
            held,
            found.map((each) => each.id),
          ),
        ).map((turn) => [turn.conversation_id, turn]),
      );
      return found.map((conversation) => {
        const turn = said.get(conversation.id);
        if (!turn) {
          return { conversation, turnId: null, ...excerptOf(conversation.firstRequest, terms) };
        }
        const holding = terms.filter((_, at) => held[at]?.has(turn.id));
        const asked = requestShown(turn);
        const inRequest = holding.every((term) => findTerms(asked, [term]).length > 0);
        return {
          conversation,
          turnId: turn.id,
          ...excerptOf(inRequest ? asked : replyShown(turn), holding),
        };
      });
    },

    /** Stops. Run before the database closes; what is left is read after the next start. */
    close(): void {
      clearTimeout(walking);
    },
  };
}
