import type { UnitText } from "../../shared/units";
import type { Logger } from "../adapters";
import type { SearchScope } from "../api";
import type {
  ConversationFileSyncItem,
  ConversationFilesAdapter,
} from "./conversationFilesAdapter";
import { relPathBudgetFor } from "./conversationFilesFormat";
import {
  type ConversationFilesGatherDeps,
  conversationFilesInputsKey,
  gatherConversationFiles,
} from "./conversationFilesGather";
import { clearManySettled } from "./conversationFilesHooks";
import { createCoreSliceYielder } from "./conversationFilesLayout";
import {
  CONVERSATION_LIBRARY_DIR,
  type ConversationFileLookup,
  type ConversationFilePlan,
  formatDocumentUnitsText,
  lookupConversationFile,
  planConversationFiles,
} from "./conversationFilesPlan";

export type {
  ConversationFileSourceDoc,
  ConversationReachSnapshot,
} from "./conversationFilesGather";

export interface ConversationFilesSyncDeps extends ConversationFilesGatherDeps {
  readonly store: ConversationFilesAdapter;
  readUnits(documentId: string): readonly UnitText[];
  readFallbackPassages?(documentId: string): readonly { page?: number | null; text: string }[];
  nowMs?(): number;
  afterLayout?(conversationId: string): Promise<void>;
  log?: Logger;
}

/**
 * Coordinates per-conversation mirrored Library files in core without Node built-ins (#4392):
 * computes live reach, plans Windows-safe unique paths and `library/INDEX.txt`, slices large
 * prepares so the event loop stays responsive, delegates incremental disk writes and cleanup to
 * `ConversationFilesAdapter`, and retains each conversation's live path map during requests.
 */
export function createConversationFilesSync(deps: ConversationFilesSyncDeps) {
  const plans = new Map<
    string,
    { plan: ConversationFilePlan; libraryDir: string; roots: readonly string[] }
  >();
  const generations = new Map<string, number>();
  const inFlight = new Set<string>();
  /** Layouts started by the User's typing, the newest per conversation, and what each was planned from. */
  const warming = new Map<string, { run: Promise<unknown>; token: object }>();
  const warmed = new Map<string, { inputsKey: string; generation: number }>();

  const bump = (id: string) => {
    generations.set(id, (generations.get(id) ?? 0) + 1);
  };

  const readDocumentText = (documentId: string): string => {
    const units = deps.readUnits(documentId);
    if (units.length > 0) return formatDocumentUnitsText(units);
    const fallback = deps.readFallbackPassages?.(documentId) ?? [];
    return fallback
      .map((each) =>
        each.page !== null && each.page !== undefined
          ? `[Page ${each.page}]\n${each.text}`
          : each.text,
      )
      .join("\n\n");
  };

  const clearAfterFailure = async (conversationId: string): Promise<void> => {
    bump(conversationId);
    plans.delete(conversationId);
    try {
      await deps.store.clear(conversationId);
    } catch (error) {
      deps.log?.warn("agents.conversationFiles.clearAfterFailureFailed", {
        error: error instanceof Error ? error.name : "unknown",
      });
    }
  };

  const layOut = async (
    conversationId: string,
    pairingId: string,
    mindId: string,
    scope: SearchScope | undefined,
    stillAllowed: (() => boolean) | undefined,
    warm: boolean,
  ): Promise<{ libraryDir: string } | null> => {
    const genAtStart = generations.get(conversationId) ?? 0;
    const isStale = () => (generations.get(conversationId) ?? 0) !== genAtStart;
    const abandoned = () => isStale() || stillAllowed?.() === false;
    inFlight.add(conversationId);
    try {
      const target = await deps.store.resolveTarget?.(conversationId);
      if (abandoned()) return null;
      const libraryDir = target?.libraryDir ?? CONVERSATION_LIBRARY_DIR;
      const roots = target
        ? [...new Set([target.conversationDir, target.realConversationDir].filter((p) => p !== ""))]
        : [];
      const maybeYield = createCoreSliceYielder();

      const inputs = await gatherConversationFiles(
        deps,
        pairingId,
        mindId,
        scope,
        maybeYield,
        abandoned,
      );
      if (!inputs) return null;
      const { reach, folders, documents, unreadyDocuments, notes, noteTexts } = inputs;
      const inputsKey = conversationFilesInputsKey(inputs, libraryDir);
      const warmedNow = warmed.get(conversationId);
      warmed.delete(conversationId);
      const held = plans.get(conversationId);
      if (
        !warm &&
        held &&
        warmedNow?.inputsKey === inputsKey &&
        warmedNow.generation === genAtStart &&
        stillAllowed?.() !== false
      ) {
        return { libraryDir: held.libraryDir };
      }

      let plannedDir = libraryDir;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        await maybeYield();
        if (abandoned()) return null;
        const budget = target
          ? relPathBudgetFor(target.conversationDir, target.realConversationDir, plannedDir)
          : undefined;
        const plan = planConversationFiles({
          libraryDir: plannedDir,
          ...(budget && {
            maxRelPathChars: budget.maxRelPathChars,
            maxDirChars: budget.maxDirChars,
          }),
          folders,
          documents,
          unreadyDocuments,
          notes,
          notSharedCount: reach.notSharedCount,
          nothingShared: reach.nothingShared,
        });
        await maybeYield();
        if (abandoned()) return null;
        const items: ConversationFileSyncItem[] = [
          ...plan.entries.map((entry) => ({
            relPath: entry.relPath,
            contentKey: entry.contentKey,
            readContent: () =>
              entry.kind === "document"
                ? readDocumentText(entry.documentId)
                : (noteTexts.get(entry.mindId) ?? ""),
          })),
          ...plan.listings.map((listing) => ({
            relPath: listing.relPath,
            contentKey: "",
            readContent: () => listing.render(),
            listing: (sizes: ReadonlyMap<string, number>) => listing.render(sizes),
          })),
        ];
        const synced = await deps.store.sync(
          conversationId,
          items,
          (sizes) => plan.renderIndex(sizes),
          plannedDir,
          deps.nowMs?.(),
        );
        if (isStale()) {
          plans.delete(conversationId);
          return null;
        }
        const actualDir = synced?.libraryDir ?? plannedDir;
        if (actualDir !== plannedDir) {
          if (attempt === 0) {
            plannedDir = actualDir;
            continue;
          }
          throw new Error(
            `Mirrored library layout landed in ${actualDir}, expected ${plannedDir}.`,
          );
        }
        plans.set(conversationId, { plan, libraryDir: actualDir, roots });
        await deps.afterLayout?.(conversationId);
        if (stillAllowed?.() === false) return null;
        if (warm) warmed.set(conversationId, { inputsKey, generation: genAtStart });
        return { libraryDir: actualDir };
      }
      throw new Error("Mirrored library layout did not settle on a folder.");
    } catch (error) {
      if (stillAllowed?.() === false) return null;
      await clearAfterFailure(conversationId);
      throw error;
    } finally {
      inFlight.delete(conversationId);
    }
  };

  const prepare = async (
    conversationId: string,
    pairingId: string,
    mindId: string,
    scope?: SearchScope,
    stillAllowed?: () => boolean,
  ): Promise<{ libraryDir: string } | null> => {
    await warming.get(conversationId)?.run;
    return layOut(conversationId, pairingId, mindId, scope, stillAllowed, false);
  };

  /** Lays out ahead of a Send; a newer call for the same conversation takes over from an older one. */
  const warm = (
    conversationId: string,
    pairingId: string,
    mindId: string,
    scope?: SearchScope,
  ): Promise<unknown> => {
    const token = {};
    const current = () => warming.get(conversationId)?.token === token;
    const run = (warming.get(conversationId)?.run ?? Promise.resolve())
      .then(() =>
        current() ? layOut(conversationId, pairingId, mindId, scope, current, true) : null,
      )
      .catch((error: unknown) => {
        deps.log?.warn("agents.conversationFiles.typedLayoutFailed", {
          error: error instanceof Error ? error.name : "unknown",
        });
      })
      .finally(() => {
        if (current()) warming.delete(conversationId);
      });
    warming.set(conversationId, { run, token });
    return run;
  };

  return {
    prepare,
    warm,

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
      return inFlight;
    },

    clear(conversationId: string): Promise<void> {
      bump(conversationId);
      plans.delete(conversationId);
      return deps.store.clear(conversationId);
    },

    clearMany(conversationIds: readonly string[]): Promise<void> {
      for (const id of conversationIds) {
        bump(id);
        plans.delete(id);
      }
      return clearManySettled(conversationIds, (id) => deps.store.clear(id));
    },

    clearAll(): Promise<void> {
      for (const id of [...plans.keys(), ...generations.keys()]) bump(id);
      plans.clear();
      return deps.store.clearAll();
    },
  };
}

export { createCoreConversationFilesLifecycle } from "./conversationFilesCleanup";
export {
  createConversationFilesCleaner,
  createCoreConversationFilesHooks,
} from "./conversationFilesHooks";
export type ConversationFilesSync = ReturnType<typeof createConversationFilesSync>;
