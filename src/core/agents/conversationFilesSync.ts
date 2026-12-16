import type { SearchScope } from "../api";
import { clearManySettled } from "./conversationFilesClearMany";
import { type ConversationFileLookup, lookupConversationFile } from "./conversationFilesPlan";
import {
  type ConversationFilesSyncDeps,
  createConversationLayOut,
  type HeldLayout,
} from "./conversationFilesPublish";
import { createConversationFilesRegistry } from "./conversationFilesRegistry";

export type {
  ConversationFileSourceDoc,
  ConversationReachSnapshot,
} from "./conversationFilesGather";
export type { ConversationFilesSyncDeps } from "./conversationFilesPublish";

/**
 * Coordinates per-conversation mirrored Library files in core without Node built-ins (#4392):
 * computes live reach, plans Windows-safe unique paths and `library/INDEX.txt`, slices large
 * prepares so the event loop stays responsive, delegates incremental disk writes and cleanup to
 * `ConversationFilesAdapter`, and retains each conversation's live path map during requests.
 */
export function createConversationFilesSync(deps: ConversationFilesSyncDeps) {
  const plans = new Map<string, HeldLayout>();
  const registry = createConversationFilesRegistry();
  const inFlight = new Set<string>();
  /** The newest layout asked for as the User types, per conversation, and what each one published was planned from. */
  const newestWarm = new Map<string, object>();
  const warmed = new Map<string, { inputsKey: string; generation: number }>();

  const forget = (conversationId: string): number => {
    plans.delete(conversationId);
    warmed.delete(conversationId);
    return registry.cancel(conversationId);
  };

  const layOut = createConversationLayOut(deps, { plans, warmed, registry, inFlight });

  const asked = (conversationId: string, pairingId: string, mindId: string): number => {
    registry.own(conversationId, { mindId, pairingId });
    return registry.generation(conversationId);
  };

  return {
    /** Lays out for a Send, after every layout already asked for this conversation has finished. */
    prepare(
      conversationId: string,
      pairingId: string,
      mindId: string,
      scope?: SearchScope,
      stillAllowed?: () => boolean,
    ): Promise<{ libraryDir: string } | null> {
      const generation = asked(conversationId, pairingId, mindId);
      return registry.queue(conversationId, () =>
        layOut({
          conversationId,
          pairingId,
          mindId,
          scope,
          generation,
          warm: false,
          superseded: () => stillAllowed?.() === false,
        }),
      );
    },

    /** Lays out ahead of a Send; a newer call for the same conversation takes over from an older one. */
    warm(
      conversationId: string,
      pairingId: string,
      mindId: string,
      scope?: SearchScope,
      allowed?: () => boolean,
    ): Promise<unknown> {
      const generation = asked(conversationId, pairingId, mindId);
      const token = {};
      newestWarm.set(conversationId, token);
      const superseded = () => newestWarm.get(conversationId) !== token;
      return registry
        .queue(conversationId, () =>
          layOut({
            conversationId,
            pairingId,
            mindId,
            scope,
            generation,
            warm: true,
            superseded,
            allowed,
          }),
        )
        .catch((error: unknown) => {
          deps.log?.warn("agents.conversationFiles.typedLayoutFailed", {
            error: error instanceof Error ? error.name : "unknown",
          });
        })
        .finally(() => {
          if (!superseded()) newestWarm.delete(conversationId);
        });
    },

    libraryDir(conversationId: string): string | null {
      return plans.get(conversationId)?.libraryDir ?? null;
    },

    lookup(
      conversationId: string,
      rawPath: string,
      options?: { readonly allowRelative?: boolean },
    ): ConversationFileLookup | null {
      const saved = plans.get(conversationId);
      if (!saved) return null;
      return lookupConversationFile(saved.plan, rawPath, {
        roots: saved.roots,
        allowRelative: options?.allowRelative,
      });
    },

    forgetPlan(conversationId: string): void {
      plans.delete(conversationId);
    },

    inFlightIds(): ReadonlySet<string> {
      return new Set([...inFlight, ...registry.queuedIds()]);
    },

    owned: registry.owned,

    async clear(conversationId: string): Promise<void> {
      const mark = forget(conversationId);
      await deps.store.clear(conversationId);
      registry.drop(conversationId, mark);
    },

    async clearMany(conversationIds: readonly string[]): Promise<void> {
      const marks = conversationIds.map((id) => [id, forget(id)] as const);
      await clearManySettled(conversationIds, (id) => deps.store.clear(id));
      for (const [id, mark] of marks) registry.drop(id, mark);
    },

    async clearAll(): Promise<void> {
      const marks = registry.ids().map((id) => [id, forget(id)] as const);
      plans.clear();
      await deps.store.clearAll();
      for (const [id, mark] of marks) registry.drop(id, mark);
    },
  };
}

export { createCoreConversationFilesLifecycle } from "./conversationFilesCleanup";
export {
  createConversationFilesCleaner,
  createCoreConversationFilesHooks,
} from "./conversationFilesHooks";
export type ConversationFilesSync = ReturnType<typeof createConversationFilesSync>;
