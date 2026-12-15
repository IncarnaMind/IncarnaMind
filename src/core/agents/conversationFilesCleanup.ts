import type { Logger } from "../adapters";
import type { Database } from "../storage";
import type { ConversationFilesCleaner } from "./conversationFilesReply";

export function clearPairingConversationFiles(
  db: Database,
  files: ConversationFilesCleaner | undefined,
  pairingId: string,
  aborted = false,
): Promise<void> {
  if (!files || aborted) return Promise.resolve();
  const ids = db
    .all<{ id: string }>("SELECT id FROM own_ai_conversations WHERE pairing_id = ?", [pairingId])
    .map((row) => row.id);
  return files.clearMany(ids);
}

/** Removes mirrored files for every live conversation tied to a Note moved to Recently Deleted (#4392). */
export function clearMindConversationFiles(
  db: Database,
  files: ConversationFilesCleaner | undefined,
  mindId: string,
  aborted = false,
): Promise<void> {
  if (!files || aborted) return Promise.resolve();
  const ids = db
    .all<{ id: string }>(
      `SELECT DISTINCT c.id FROM own_ai_conversations c
       WHERE c.deleted_at IS NULL
         AND (
           c.mind_id = ?
           OR EXISTS (
             SELECT 1 FROM own_ai_conversation_notes n
             WHERE n.conversation_id = c.id AND n.deleted_at IS NULL AND n.mind_id = ?
           )
         )`,
      [mindId, mindId],
    )
    .map((row) => row.id);
  return ids.length > 0 ? files.clearMany(ids) : Promise.resolve();
}

export async function clearPairingAfterStop(
  db: Database,
  files: ConversationFilesCleaner | undefined,
  pairingId: string,
  aborted: boolean,
  log?: Logger,
  skip?: boolean,
): Promise<void> {
  if (skip) return;
  try {
    await clearPairingConversationFiles(db, files, pairingId, aborted);
  } catch (error) {
    log?.warn("agents.conversationFiles.clearAfterStopFailed", {
      error: error instanceof Error ? error.name : "unknown",
    });
  }
}

/** Clears mirrored files on consent revoke: retries once on error, then records Activity if still failing (#4392). */
export async function clearPairingFilesWithRetry(
  clear: () => Promise<void>,
  onFailed: () => void,
  log?: Logger,
): Promise<void> {
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      await clear();
      return;
    } catch (error) {
      log?.warn("agents.conversationFiles.clearOnRevokeFailed", {
        attempt,
        error: error instanceof Error ? error.name : "unknown",
      });
    }
  }
  onFailed();
}

export function revokePairingConversationFiles(
  enabled: boolean,
  flowId: string,
  serviceId: string,
  clear: (pairingId: string) => Promise<void>,
  recordFailed: (pairingId: string) => void,
  log?: Logger,
): void {
  if (!enabled || flowId !== "hosted-agents" || !serviceId.startsWith("agent:")) return;
  const pairingId = serviceId.slice("agent:".length);
  void clearPairingFilesWithRetry(
    () => clear(pairingId),
    () => recordFailed(pairingId),
    log,
  );
}

export function createCoreConversationFilesLifecycle(
  enabled: boolean,
  ownAiConversations: {
    clearConversationFiles(): Promise<void>;
    clearPairingConversationFiles(pairingId: string): Promise<void>;
    clearMindConversationFiles(mindId: string): Promise<void>;
    pairingsWithConversations(): string[];
  },
  agents: { recordFilesClearFailed(pairingId: string): void },
  lifetime: AbortSignal,
  log?: Logger,
) {
  let localClearPending = false;
  return {
    clearMind: enabled
      ? (mindId: string): Promise<void> =>
          ownAiConversations.clearMindConversationFiles(mindId).catch((error: unknown) =>
            log?.warn("agents.conversationFiles.clearOnMindDeleteFailed", {
              error: error instanceof Error ? error.name : "unknown",
            }),
          )
      : undefined,
    revokePairing(flowId: string, serviceId: string): void {
      revokePairingConversationFiles(
        enabled,
        flowId,
        serviceId,
        ownAiConversations.clearPairingConversationFiles,
        (id) => {
          if (!lifetime.aborted) agents.recordFilesClearFailed(id);
        },
        log,
      );
    },
    /** Clears mirrored files after cloud Answers stop; reports via Activity without rejecting (#4392). */
    async onLocalMode(localOnly: boolean, toggled: boolean): Promise<void> {
      if (!enabled) return;
      if (!localOnly) {
        localClearPending = false;
        return;
      }
      if (!toggled && !localClearPending) return;
      localClearPending = true;
      try {
        await ownAiConversations.clearConversationFiles();
        localClearPending = false;
      } catch (error) {
        log?.warn("agents.conversationFiles.clearOnLocalModeFailed", {
          error: error instanceof Error ? error.name : "unknown",
        });
        if (!lifetime.aborted) {
          for (const pairingId of ownAiConversations.pairingsWithConversations()) {
            agents.recordFilesClearFailed(pairingId);
          }
        }
      }
    },
  };
}

export function conversationFilesCleanup(
  db: Database,
  options: {
    conversationFiles?: ConversationFilesCleaner;
    conversationFilesClear?: ConversationFilesCleaner;
    lifetime?: AbortSignal;
    log?: Logger;
  },
) {
  const files = options.conversationFiles ?? options.conversationFilesClear;
  const onClearFailed =
    options.conversationFilesClear?.onClearFailed ?? options.conversationFiles?.onClearFailed;
  const { lifetime, log } = options;
  return {
    clearMany: (conversationIds: readonly string[]): Promise<void> =>
      files && !lifetime?.aborted ? files.clearMany(conversationIds) : Promise.resolve(),
    /** Clears mirrored files before purging; never blocks purge on clear failure, reporting after (#4392). */
    async clearAndPurge(
      deletedIds: readonly string[],
      purgeOne: (id: string) => Promise<void>,
    ): Promise<void> {
      let failed = false;
      if (files && !lifetime?.aborted && deletedIds.length > 0) {
        try {
          await files.clearMany(deletedIds);
        } catch (error) {
          failed = true;
          log?.warn("agents.conversationFiles.clearOnDeleteFailed", {
            error: error instanceof Error ? error.name : "unknown",
          });
        }
      }
      for (const id of deletedIds) await purgeOne(id);
      if (failed && !lifetime?.aborted && onClearFailed) {
        const pairings = new Set<string>();
        for (const id of deletedIds) {
          const row = db.get<{ pairing_id: string }>(
            "SELECT pairing_id FROM own_ai_conversations WHERE id = ?",
            [id],
          );
          if (row?.pairing_id) pairings.add(row.pairing_id);
        }
        for (const pairingId of pairings) onClearFailed(pairingId);
      }
    },
    clearConversationFiles: (): Promise<void> => files?.clearAll() ?? Promise.resolve(),
    clearPairingConversationFiles: (pairingId: string): Promise<void> =>
      clearPairingConversationFiles(db, files, pairingId, lifetime?.aborted),
    clearMindConversationFiles: (mindId: string): Promise<void> =>
      clearMindConversationFiles(db, files, mindId, lifetime?.aborted),
    clearAfterStop: (pairingId: string, skip?: boolean): Promise<void> =>
      clearPairingAfterStop(db, files, pairingId, lifetime?.aborted === true, log, skip),
  };
}
