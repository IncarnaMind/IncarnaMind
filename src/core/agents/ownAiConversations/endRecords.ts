import type { Database } from "../../storage";
import { unsavedReason } from "../../unsavedChanges";
import type { TurnRow } from "../ownAiTurnHydrate";
import { type FinishedTurnColumns, persistFinishedTurn } from "../ownAiTurnPersist";
import type { OwnAiConversationsOptions } from "./types";

const RETRY_MS = [1_000, 2_000, 5_000, 10_000, 30_000];

interface Waiting {
  turnId: string;
  conversationId: string;
  write: () => void;
}

/**
 * Writes down how requests ended. What a full disk or a busy file refuses waits here, in order, and
 * is tried again until it is stored or IncarnaMind quits: the windows hear of the end at once, so
 * the request never stays working (#5195).
 */
export function createEndRecords(options: OwnAiConversationsOptions, db: Database) {
  const waiting: Waiting[] = [];
  /** How the requests whose end isn't stored yet ended, by request. */
  const ends = new Map<string, FinishedTurnColumns>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let tries = 0;

  /** A conversation deleted meanwhile had its words cleared: they don't come back. */
  const deleted = (turnId: string) =>
    db.get("SELECT 1 FROM own_ai_turns WHERE id = ? AND deleted_at IS NULL", [turnId]) ===
    undefined;

  const store = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    const stored = new Set<string>();
    for (let next = waiting[0]; next; next = waiting[0]) {
      const { turnId, conversationId, write } = next;
      try {
        if (!deleted(turnId)) db.transaction(write);
        stored.add(conversationId);
      } catch (error) {
        options.log.warn("agents.ownAiConversation.endFailed", {
          turnId,
          error: error instanceof Error ? error.name : "unknown",
        });
        if (unsavedReason(error) !== "other") break;
      }
      waiting.shift();
      if (!waiting.some((each) => each.turnId === turnId)) ends.delete(turnId);
    }
    if (waiting.length === 0) tries = 0;
    else if (!options.lifetime.aborted) {
      timer = setTimeout(retry, RETRY_MS[Math.min(tries, RETRY_MS.length - 1)]);
      timer.unref?.();
      tries += 1;
    }
    return stored;
  };
  const retry = () => {
    for (const conversationId of store()) options.changed?.(conversationId);
  };
  // Before the database closes.
  options.lifetime.addEventListener("abort", () => waiting.length > 0 && store(), { once: true });

  return {
    /** Stores the end, then what else is written of it, each on its own. */
    keep(
      turn: { turnId: string; conversationId: string },
      end: FinishedTurnColumns,
      also: readonly (() => void)[],
    ): void {
      ends.set(turn.turnId, end);
      const { turnId, conversationId } = turn;
      for (const write of [() => persistFinishedTurn(db, turnId, end), ...also]) {
        waiting.push({ turnId, conversationId, write });
      }
      store();
    },
    /** The request's row as it reads once its end is stored. */
    asEnded<Row extends TurnRow>(row: Row): Row {
      const end = ends.get(row.id);
      return end
        ? {
            ...row,
            ...end,
            model: row.model ?? end.model,
            seen_at: row.seen_at ?? end.seen_at,
          }
        : row;
    },
  };
}

export type EndRecords = ReturnType<typeof createEndRecords>;
