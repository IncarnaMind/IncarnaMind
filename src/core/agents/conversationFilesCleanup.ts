import type { Logger } from "../adapters";
import type { Database } from "../storage";
import { collectFailedClearPaths, unverifiedFolderPathsOf } from "./conversationFilesAdapter";
import { CLEAR_CONCURRENCY, clearManyCollectingFailures } from "./conversationFilesClearMany";
import { withOwned } from "./conversationFilesRegistry";
import type { ConversationFilesCleaner } from "./conversationFilesReply";

export { createCoreConversationFilesLifecycle } from "./conversationFilesLifecycle";

export async function markPendingClearMany(
  files: ConversationFilesCleaner | undefined,
  conversationIds: readonly string[],
  aborted = false,
  log?: Logger,
): Promise<void> {
  if (!files?.markPendingClear || aborted || conversationIds.length === 0) return;
  const mark = files.markPendingClear;
  const { errors } = await clearManyCollectingFailures(
    conversationIds,
    (id) => mark(id),
    CLEAR_CONCURRENCY,
  );
  if (errors.length > 0) {
    const first = errors[0];
    log?.warn("agents.conversationFiles.markPendingClearFailed", {
      error: first instanceof Error ? first.name : "unknown",
    });
  }
}

export function markPairingPendingClear(
  db: Database,
  files: ConversationFilesCleaner | undefined,
  pairingId: string,
  aborted = false,
  log?: Logger,
): Promise<void> {
  if (!files?.markPendingClear || aborted) return Promise.resolve();
  let ids: string[];
  try {
    ids = withOwned(
      files?.owned?.(),
      db.all<{ id: string }>("SELECT id FROM own_ai_conversations WHERE pairing_id = ?", [
        pairingId,
      ]),
      (each) => each.pairingId === pairingId,
    ).map((row) => row.id);
  } catch (error) {
    log?.warn("agents.conversationFiles.markPendingClearFailed", {
      error: error instanceof Error ? error.name : "unknown",
    });
    return Promise.resolve();
  }
  return markPendingClearMany(files, ids, aborted, log);
}

/** Marked pending first, so a clear that fails is retried by the next sweep (#4392). */
export async function clearPairingConversationFiles(
  db: Database,
  files: ConversationFilesCleaner | undefined,
  pairingId: string,
  aborted = false,
  inUse?: ReadonlySet<string>,
): Promise<void> {
  if (!files || aborted) return;
  const ids = withOwned(
    files?.owned?.(),
    db.all<{ id: string }>("SELECT id FROM own_ai_conversations WHERE pairing_id = ?", [pairingId]),
    (each) => each.pairingId === pairingId,
  ).map((row) => row.id);
  await markPendingClearMany(files, ids, aborted);
  await files.clearMany(ids, inUse);
}

/** Removes mirrored files for live conversations tied to one or more Notes with bounded concurrency (#4392). */
export async function clearMindsConversationFiles(
  db: Database,
  files: ConversationFilesCleaner | undefined,
  mindIds: readonly string[],
  aborted = false,
): Promise<{
  readonly failedPairings: string[];
  readonly failedPathsByPairing: ReadonlyMap<string, readonly string[]>;
  readonly unverifiedPaths: readonly string[];
  readonly errors: unknown[];
}> {
  const uniqueMinds = [...new Set(mindIds)];
  if (!files || aborted || uniqueMinds.length === 0) {
    return { failedPairings: [], failedPathsByPairing: new Map(), unverifiedPaths: [], errors: [] };
  }
  const placeholders = uniqueMinds.map(() => "?").join(", ");
  const minds = new Set(uniqueMinds);
  const rows = withOwned(
    files?.owned?.(),
    db.all<{ id: string; pairing_id: string }>(
      `SELECT DISTINCT c.id, c.pairing_id FROM own_ai_conversations c
     WHERE c.deleted_at IS NULL
       AND (
         c.mind_id IN (${placeholders})
         OR EXISTS (
           SELECT 1 FROM own_ai_conversation_notes n
           WHERE n.conversation_id = c.id AND n.deleted_at IS NULL AND n.mind_id IN (${placeholders})
         )
       )`,
      [...uniqueMinds, ...uniqueMinds],
    ),
    (each) => minds.has(each.mindId),
  );
  if (rows.length === 0) {
    return { failedPairings: [], failedPathsByPairing: new Map(), unverifiedPaths: [], errors: [] };
  }
  const pairingById = new Map(
    rows.flatMap((row) => (row.pairing_id ? [[row.id, row.pairing_id] as const] : [])),
  );
  // Marked first: a clear cut short by a quit is finished at the next start, not laid out again
  // (#4392).
  await markPendingClearMany(
    files,
    rows.map((row) => row.id),
    aborted,
  );
  const { failedIds, errors } = await clearManyCollectingFailures(
    rows.map((row) => row.id),
    (id) => files.clear(id),
    CLEAR_CONCURRENCY,
  );
  return { ...collectFailedClearPaths(failedIds, errors, pairingById), errors };
}

/** Removes mirrored files for every live conversation tied to a Note moved to Recently Deleted (#4392). */
export async function clearMindConversationFiles(
  db: Database,
  files: ConversationFilesCleaner | undefined,
  mindId: string,
  aborted = false,
): Promise<void> {
  const { errors } = await clearMindsConversationFiles(db, files, [mindId], aborted);
  if (errors.length === 1) throw errors[0];
  if (errors.length > 1) {
    throw new AggregateError(errors, "Failed to clear one or more mirrored Library folders.");
  }
}

export async function clearPairingAfterStop(
  db: Database,
  files: ConversationFilesCleaner | undefined,
  pairingId: string,
  aborted: boolean,
  log?: Logger,
  skip?: boolean,
  onClearLeftBehind?: (paths: readonly string[]) => void,
): Promise<void> {
  if (skip) return;
  await markPairingPendingClear(db, files, pairingId, aborted, log);
  try {
    await clearPairingConversationFiles(db, files, pairingId, aborted);
  } catch (error) {
    log?.warn("agents.conversationFiles.clearAfterStopFailed", {
      error: error instanceof Error ? error.name : "unknown",
    });
    if (!aborted) {
      const paths = unverifiedFolderPathsOf(error);
      if (paths.length > 0) onClearLeftBehind?.(paths);
    }
  }
}

/** Clears mirrored files on consent revoke: retries once on error, then records Activity if still failing (#4392). */
export async function clearPairingFilesWithRetry(
  clear: () => Promise<void>,
  onFailed: (error?: unknown) => void,
  log?: Logger,
  onSucceeded?: () => void,
): Promise<void> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      await clear();
      onSucceeded?.();
      return;
    } catch (error) {
      lastError = error;
      log?.warn("agents.conversationFiles.clearOnRevokeFailed", {
        attempt,
        error: error instanceof Error ? error.name : "unknown",
      });
    }
  }
  onFailed(lastError);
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
  const onClearLeftBehind =
    options.conversationFilesClear?.onClearLeftBehind ??
    options.conversationFiles?.onClearLeftBehind;
  const { lifetime, log } = options;
  return {
    clearMany: (conversationIds: readonly string[]): Promise<void> =>
      files && !lifetime?.aborted ? files.clearMany(conversationIds) : Promise.resolve(),
    /** Clears mirrored files before purging; never blocks purge on clear failure, reporting after (#4392). */
    async clearAndPurge(
      deletedIds: readonly string[],
      purgeOne: (id: string) => Promise<void>,
    ): Promise<void> {
      const pairingById = new Map<string, string>();
      for (const id of deletedIds) {
        const row = db.get<{ pairing_id: string }>(
          "SELECT pairing_id FROM own_ai_conversations WHERE id = ?",
          [id],
        );
        if (row?.pairing_id) pairingById.set(id, row.pairing_id);
      }
      let failedIds: string[] = [];
      let failedErrors: unknown[] = [];
      if (files && !lifetime?.aborted && deletedIds.length > 0) {
        await markPendingClearMany(files, deletedIds, lifetime?.aborted, log);
        const res = await clearManyCollectingFailures(deletedIds, (id) => files.clear(id));
        failedIds = res.failedIds;
        failedErrors = res.errors;
        if (res.errors.length > 0) {
          const first = res.errors[0];
          log?.warn("agents.conversationFiles.clearOnDeleteFailed", {
            error: first instanceof Error ? first.name : "unknown",
          });
        }
      }
      for (const id of deletedIds) await purgeOne(id);
      if (failedIds.length > 0 && !lifetime?.aborted) {
        const { failedPairings, failedPathsByPairing, unverifiedPaths } = collectFailedClearPaths(
          failedIds,
          failedErrors,
          pairingById,
        );
        if (unverifiedPaths.length > 0) onClearLeftBehind?.(unverifiedPaths);
        if (onClearFailed) {
          for (const pairingId of failedPairings) {
            onClearFailed(pairingId, failedPathsByPairing.get(pairingId));
          }
        }
      }
    },
    clearConversationFiles: (): Promise<void> => files?.clearAll() ?? Promise.resolve(),
    /** After a program's rows are forgotten: its typed-only conversations have none (#4392). */
    async clearOwnedByPairing(pairingId: string): Promise<void> {
      const owned = files?.owned?.() ?? [];
      const ids = owned.filter((each) => each.pairingId === pairingId).map((each) => each.id);
      if (!files || lifetime?.aborted || ids.length === 0) return;
      await files.clearMany(ids).catch((error: unknown) => {
        log?.warn("agents.conversationFiles.clearOnForgetFailed", {
          error: error instanceof Error ? error.name : "unknown",
        });
      });
    },
    markPairingConversationFilesPendingClear: (pairingId: string): Promise<void> =>
      markPairingPendingClear(db, files, pairingId, lifetime?.aborted, log),
    clearPairingConversationFiles: (
      pairingId: string,
      inUse?: ReadonlySet<string>,
    ): Promise<void> =>
      clearPairingConversationFiles(db, files, pairingId, lifetime?.aborted, inUse),
    clearMindConversationFiles: (mindId: string): Promise<void> =>
      clearMindConversationFiles(db, files, mindId, lifetime?.aborted),
    async clearMindsConversationFiles(mindIds: readonly string[]): Promise<void> {
      const { failedPairings, failedPathsByPairing, unverifiedPaths, errors } =
        await clearMindsConversationFiles(db, files, mindIds, lifetime?.aborted);
      if (errors.length > 0) {
        const first = errors[0];
        log?.warn("agents.conversationFiles.clearOnMindDeleteFailed", {
          error: first instanceof Error ? first.name : "unknown",
        });
        if (!lifetime?.aborted) {
          if (unverifiedPaths.length > 0) onClearLeftBehind?.(unverifiedPaths);
          if (onClearFailed) {
            for (const pairingId of failedPairings) {
              onClearFailed(pairingId, failedPathsByPairing.get(pairingId));
            }
          }
        }
      }
    },
    clearAfterStop: (pairingId: string, skip?: boolean): Promise<void> =>
      clearPairingAfterStop(
        db,
        files,
        pairingId,
        lifetime?.aborted === true,
        log,
        skip,
        onClearLeftBehind,
      ),
  };
}
