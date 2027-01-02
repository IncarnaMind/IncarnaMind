import type { OwnAiClient } from "../../adapters";
import type { CheckNumbering } from "../../answers/checks/judgedOutside";
import type { NoteTurnEvent } from "../../api";
import { errorCodeOf } from "../../errors";
import type { Database } from "../../storage";
import type * as convFiles from "../conversationFilesTurn";
import * as activeNoteConversation from "../noteActiveConversation";
import type * as noteChoices from "../notePendingChoices";
import { ERASE_TURN_CONTENT_SQL } from "../ownAiTurnPersist";
import type { createConversationSessions } from "../sessionState";
import type { Held, Preflighting, Running } from "./runtimeTypes";
import type { ConversationRow, OwnAiConversationsOptions } from "./types";

export interface ForgetContext {
  options: OwnAiConversationsOptions;
  db: Database;
  running: Map<string, Running>;
  preflighting: Map<string, Preflighting>;
  held: Map<string, Held[]>;
  deleting: Map<string, number>;
  fallbackPartBound: Set<string>;
  chosenModes: Map<string, string>;
  chosenModels: Map<string, noteChoices.ChosenModelEntry>;
  ownModes: Map<string, string>;
  modeBefore: Map<string, string | undefined>;
  refusedModes: Map<string, string>;
  ranOn: Map<string, string>;
  checkNumberings: Map<string, Map<string, CheckNumbering>>;
  lastEnded: Map<string, NoteTurnEvent>;
  sessions: ReturnType<typeof createConversationSessions>;
  readonly closeWarmLeases: (filter?: {
    pairingId?: string;
    client?: OwnAiClient;
    conversationId?: string;
    idleOnly?: boolean;
    backgroundRunner?: boolean;
  }) => Promise<void>;
  readonly filesCleanup: ReturnType<typeof convFiles.conversationFilesCleanup>;
  readonly nextHeld: (conversationId: string) => void;
  readonly conversationById: (conversationId: string) => ConversationRow | null;
}

export function createForget(ctx: ForgetContext) {
  const {
    options,
    db,
    running,
    preflighting,
    held,
    deleting,
    fallbackPartBound,
    chosenModes,
    chosenModels,
    ownModes,
    modeBefore,
    refusedModes,
    ranOn,
    checkNumberings,
    lastEnded,
    sessions,
  } = ctx;

  /**
   * Has the agent remove a deleted conversation's files; once it has, they no longer wait to be
   * removed at the next start.
   */
  async function purged(id: string): Promise<void> {
    fallbackPartBound.delete(id);
    try {
      const traceRemoved = await options.requestTraces?.remove(id);
      if (!options.runner) return;
      if (!(await options.runner.purge(id))) {
        options.log.warn("agents.ownAiConversation.notPurged", { conversationId: id });
        return;
      }
      if (traceRemoved === false || options.lifetime.aborted) return;
      db.run("UPDATE own_ai_conversations SET purge_pending = 0, updated_at = ? WHERE id = ?", [
        options.now(),
        id,
      ]);
    } catch (error) {
      options.log.warn("agents.ownAiConversation.purgeFailed", {
        conversationId: id,
        error: error instanceof Error ? error.name : "unknown",
        code: errorCodeOf(error),
      });
    }
  }

  const isDeleting = (conversationId: string) => (deleting.get(conversationId) ?? 0) > 0;

  /**
   * Deletes conversations, IncarnaMind's record and the agent's transcript alike: the agent is
   * asked to purge each one's working folder; one it can't be asked about goes in its own sweep.
   * When `recheck` is given (as for `dropPurged`), eligibility is re-evaluated inside the deletion
   * transaction after running turns settle so a conversation joined by a live Note meanwhile stays.
   */
  async function forget(
    rows: readonly Pick<ConversationRow, "id">[],
    recheck?: (ids: readonly string[]) => string[],
    forgetOptions?: { backgroundRunner?: boolean },
  ): Promise<string[]> {
    if (rows.length === 0) return [];
    // Mark as deleting before stopping so a stopped run's cleanup never starts a queued or held turn.
    const candidateIds = rows.map((row) => row.id);
    const idSet = new Set(candidateIds);
    for (const id of idSet) deleting.set(id, (deleting.get(id) ?? 0) + 1);
    let deletedIds: string[] = [];
    try {
      if (!recheck) {
        for (const id of idSet) held.delete(id);
      }
      const runsOn = () => [...running.values()].filter((each) => idSet.has(each.conversationId));
      const preflightsOn = () =>
        [...preflighting.values()].filter((each) => idSet.has(each.conversationId));
      // Until none runs: one begun as the others ended would write after the files are removed
      // (#3985). With `recheck`, one begun meanwhile is a live Note's, which keeps it (#3731).
      for (
        let going = [...runsOn(), ...preflightsOn()];
        going.length > 0;
        going = recheck ? [] : [...runsOn(), ...preflightsOn()]
      ) {
        for (const each of going) each.stop.abort();
        await Promise.all(going.map((each) => each.ended));
      }
      if (recheck && options.lifetime.aborted) return [];
      const at = options.now();
      const deletedTurnIds: string[] = [];
      deletedIds = db.transaction(() => {
        const targetIds = recheck ? recheck(candidateIds) : candidateIds;
        for (const id of targetIds) {
          for (const row of db.all<{ id: string }>(
            "SELECT id FROM own_ai_turns WHERE conversation_id = ? AND deleted_at IS NULL",
            [id],
          )) {
            deletedTurnIds.push(row.id);
          }
          // Its files stay to be removed until the purge says they are, whatever stops it first (#3985).
          db.run(
            `UPDATE own_ai_conversations SET title = NULL, deleted_at = ?, updated_at = ?, purge_pending = 1
             WHERE id = ? AND deleted_at IS NULL`,
            [at, at, id],
          );
          db.run(
            `UPDATE own_ai_conversation_notes SET mind_title = '', deleted_at = ?, updated_at = ?
             WHERE conversation_id = ? AND deleted_at IS NULL`,
            [at, at, id],
          );
          // What the User typed and selected, each reply, its stored citations and check doc, and
          // what the AI asked go; the rows stay as deletions to sync.
          db.run(
            `UPDATE own_ai_questions SET value = '', server = NULL, our_tool = NULL, deleted_at = ?, updated_at = ?
             WHERE deleted_at IS NULL
               AND turn_id IN (SELECT id FROM own_ai_turns WHERE conversation_id = ?)`,
            [at, at, id],
          );
          db.run(
            `UPDATE own_ai_turns
             SET ${ERASE_TURN_CONTENT_SQL}, deleted_at = ?, updated_at = ?
             WHERE conversation_id = ? AND deleted_at IS NULL`,
            [at, at, id],
          );
          options.outputs?.deleteByConversation(id, at);
        }
        if (deletedTurnIds.length > 0) options.releaseReplyRetention?.(deletedTurnIds);
        activeNoteConversation.clear(db, options.newId, at, targetIds);
        return targetIds;
      });
      if (deletedTurnIds.length > 0) options.stopReplyChecks?.(deletedTurnIds);
      if (deletedIds.length > 0) options.outputs?.notify();
      for (const id of deletedIds) {
        for (const kept of [
          chosenModes,
          chosenModels,
          ownModes,
          modeBefore,
          refusedModes,
          ranOn,
          checkNumberings,
        ])
          kept.delete(id);
        fallbackPartBound.delete(id);
        held.delete(id);
        lastEnded.delete(id);
        sessions.delete(id);
      }
      for (const id of deletedIds) {
        await ctx.closeWarmLeases({
          conversationId: id,
          ...(forgetOptions?.backgroundRunner && { backgroundRunner: true }),
        });
      }
      await ctx.filesCleanup.clearAndPurge(deletedIds, purged);
      return deletedIds;
    } finally {
      const deletedSet = new Set(deletedIds);
      for (const id of idSet) {
        const left = (deleting.get(id) ?? 1) - 1;
        if (left <= 0) deleting.delete(id);
        else deleting.set(id, left);
        if (left <= 0 && !deletedSet.has(id) && !options.lifetime.aborted) ctx.nextHeld(id);
      }
    }
  }

  return {
    purged,
    isDeleting,
    forget,
    /** Permanently deletes one conversation from IncarnaMind and purges the agent's transcript (#3731). */
    async remove(conversationId: string): Promise<void> {
      const row = ctx.conversationById(conversationId);
      if (!row) return;
      await forget([row]);
      options.changed?.(conversationId);
    },
  };
}
