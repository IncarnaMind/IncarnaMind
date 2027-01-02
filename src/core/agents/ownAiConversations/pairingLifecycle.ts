import type { OwnAiClient } from "../../adapters";
import type { Database } from "../../storage";
import type * as convFiles from "../conversationFilesTurn";
import { stopPairingWork } from "../heldEdit";
import * as activeNoteConversation from "../noteActiveConversation";
import * as notePairingModels from "../notePairingModels";
import type * as noteChoices from "../notePendingChoices";
import type { USER_STOP } from "../runStop";
import type { Held, Preflighting, Running } from "./runtimeTypes";
import type { ConversationRow, OwnAiConversationsOptions } from "./types";

export interface PairingLifecycleContext {
  options: OwnAiConversationsOptions;
  db: Database;
  running: Map<string, Running>;
  preflighting: Map<string, Preflighting>;
  held: Map<string, Held[]>;
  purgingPending: Set<string>;
  choiceHelpers: ReturnType<typeof noteChoices.createNoteChoiceHelpers>;
  chosenModes: Map<string, string>;
  ownModes: Map<string, string>;
  modeBefore: Map<string, string | undefined>;
  refusedModes: Map<string, string>;
  readonly isDeleting: (conversationId: string) => boolean;
  readonly purged: (id: string) => Promise<void>;
  readonly forget: (
    rows: readonly Pick<ConversationRow, "id">[],
    recheck?: (ids: readonly string[]) => string[],
    forgetOptions?: { backgroundRunner?: boolean },
  ) => Promise<string[]>;
  readonly heldUnsent: (conversationId: string, only?: (each: Held) => boolean) => boolean;
  readonly toldHeld: (conversationId: string) => void;
  readonly closeWarmLeases: (filter?: {
    pairingId?: string;
    client?: OwnAiClient;
    conversationId?: string;
    idleOnly?: boolean;
    backgroundRunner?: boolean;
  }) => Promise<void>;
  readonly filesCleanup: ReturnType<typeof convFiles.conversationFilesCleanup>;
  readonly stop: (key: string, reason?: typeof USER_STOP) => void;
}

export function createPairingLifecycle(ctx: PairingLifecycleContext) {
  const {
    options,
    db,
    running,
    preflighting,
    held,
    purgingPending,
    choiceHelpers,
    chosenModes,
    ownModes,
    modeBefore,
    refusedModes,
  } = ctx;

  return {
    /**
     * Deletes conversations whose Notes have all been deleted for good: a conversation another
     * non-purged Note shares stays; one that touched only purged Note(s) goes with them,
     * transcript included (#3731, ADR-0034).
     */
    async dropPurged(): Promise<void> {
      if (options.runner || options.requestTraces) {
        const pending = db.all<{ id: string }>(
          "SELECT id FROM own_ai_conversations WHERE purge_pending = 1",
        );
        for (const { id } of pending) {
          if (options.lifetime.aborted) break;
          if (purgingPending.has(id) || ctx.isDeleting(id)) continue;
          purgingPending.add(id);
          try {
            await ctx.purged(id);
          } finally {
            purgingPending.delete(id);
          }
        }
      }
      if (options.lifetime.aborted) return;
      const purgedOnlyClause = `
        c.deleted_at IS NULL
        AND (
          (
            EXISTS (
              SELECT 1 FROM own_ai_conversation_notes n
              JOIN minds m ON m.id = n.mind_id
              WHERE n.conversation_id = c.id
                AND n.deleted_at IS NULL
                AND m.purged_at IS NOT NULL
            )
            AND NOT EXISTS (
              SELECT 1 FROM own_ai_conversation_notes n
              LEFT JOIN minds m ON m.id = n.mind_id
              WHERE n.conversation_id = c.id
                AND n.deleted_at IS NULL
                AND (m.id IS NULL OR m.purged_at IS NULL)
            )
          )
          OR (
            NOT EXISTS (
              SELECT 1 FROM own_ai_conversation_notes n
              WHERE n.conversation_id = c.id AND n.deleted_at IS NULL
            )
            AND c.mind_id IN (SELECT id FROM minds WHERE purged_at IS NOT NULL)
          )
        )`;
      const doomed = db.all<{ id: string }>(
        `SELECT c.id FROM own_ai_conversations c WHERE ${purgedOnlyClause}`,
      );
      if (doomed.length === 0) return;
      const deleted = await ctx.forget(doomed, (ids) => {
        if (ids.length === 0) return [];
        return db
          .all<{ id: string }>(
            `SELECT c.id FROM own_ai_conversations c
             WHERE c.id IN (SELECT value FROM json_each(?))
               AND ${purgedOnlyClause}`,
            [JSON.stringify(ids)],
          )
          .map((row) => row.id);
      });
      if (deleted.length > 0) options.changed?.();
    },

    /**
     * Stops active and queued turns for a pairing whose Note switch was turned off or consent
     * revoked, keeping every saved conversation, reply, and Citation with zero purge calls.
     */
    async stopPairing(pairingId: string, stopOpts?: { skipFilesClear?: boolean }): Promise<void> {
      const ofPairing = (each: Held) => each.pairing.id === pairingId;
      for (const [conversationId, queued] of [...held.entries()]) {
        if (!queued.some(ofPairing)) continue;
        ctx.heldUnsent(conversationId, ofPairing);
        ctx.toldHeld(conversationId);
      }
      await stopPairingWork({
        pairingId,
        running,
        preflighting,
        closeWarm: () => ctx.closeWarmLeases({ pairingId, backgroundRunner: true }),
      });
      await ctx.filesCleanup.clearAfterStop(pairingId, stopOpts?.skipFilesClear);
    },

    /** Drops chosen, pending, and remembered mode picks for a pairing (e.g. custom program changed). */
    resetPairingModes(pairingId: string): void {
      choiceHelpers.clearPairing(pairingId);
      notePairingModels.clearPairingState(db, options.now(), pairingId);
      db.run(
        `UPDATE own_ai_conversations
         SET chosen_mode = NULL, updated_at = ?
         WHERE pairing_id = ? AND deleted_at IS NULL`,
        [options.now(), pairingId],
      );
      const rows = db.all<{ id: string; mind_id: string }>(
        "SELECT id, mind_id FROM own_ai_conversations WHERE pairing_id = ?",
        [pairingId],
      );
      for (const row of rows) {
        chosenModes.delete(row.id);
        ownModes.delete(row.id);
        modeBefore.delete(row.id);
        refusedModes.delete(row.id);
        options.moded(row.id, row.mind_id);
      }
      options.moded(null, "");
      options.modeled?.(null, null);
    },

    /** Deletes a connection's conversations once the connection is removed. */
    async forgetPairing(pairingId: string): Promise<void> {
      for (const [conversationId, run] of running) {
        if (run.pairing.id === pairingId) ctx.stop(conversationId);
      }
      for (const [conversationId, preflight] of preflighting) {
        if (preflight.pairing.id === pairingId) ctx.stop(conversationId);
      }
      choiceHelpers.clearPairing(pairingId);
      notePairingModels.dropPairing(db, options.now(), pairingId);
      await ctx.closeWarmLeases({ pairingId, backgroundRunner: true });
      await ctx.forget(
        db.all<{ id: string }>(
          "SELECT id FROM own_ai_conversations WHERE pairing_id = ? AND deleted_at IS NULL",
          [pairingId],
        ),
        undefined,
        { backgroundRunner: true },
      );
      await ctx.filesCleanup.clearOwnedByPairing(pairingId);
      activeNoteConversation.dropPairing(db, options.newId, options.now(), pairingId);
      options.changed?.();
    },
  };
}
