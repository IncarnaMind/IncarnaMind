import type { UnitText } from "../../shared/units";
import type { Logger } from "../adapters";
import type { SearchScope } from "../api";
import type { ConversationFilesAdapter } from "./conversationFilesAdapter";
import { relPathBudgetFor } from "./conversationFilesFormat";
import {
  type ConversationFilesGatherDeps,
  conversationFilesInputsKey,
  gatherConversationFiles,
} from "./conversationFilesGather";
import { buildConversationSyncItems, createCoreSliceYielder } from "./conversationFilesLayout";
import {
  bindingsToRecord,
  type ConversationBindingsMap,
  mergeConversationBindings,
  updateDocumentBindings,
} from "./conversationFilesPaths";
import {
  CONVERSATION_LIBRARY_DIR,
  type ConversationFilePlan,
  formatDocumentUnitsText,
  planConversationFiles,
} from "./conversationFilesPlan";
import type { ConversationFilesRegistry } from "./conversationFilesRegistry";

export interface ConversationFilesSyncDeps extends ConversationFilesGatherDeps {
  readonly store: ConversationFilesAdapter;
  readUnits(documentId: string): readonly UnitText[];
  readFallbackPassages?(documentId: string): readonly { page?: number | null; text: string }[];
  nowMs?(): number;
  afterLayout?(conversationId: string): Promise<void>;
  log?: Logger;
}

export interface LayoutRequest {
  readonly conversationId: string;
  readonly pairingId: string;
  readonly mindId: string;
  readonly scope: SearchScope | undefined;
  /** The registry's mark when it was asked for: a clear since cancels it. */
  readonly generation: number;
  readonly warm: boolean;
  /** A newer request took over; what was written stays for it. */
  superseded(): boolean;
  /** Whether it may still be laid out at all; once it may not, what it wrote is removed. */
  allowed?(): boolean;
}

export interface HeldLayout {
  readonly plan: ConversationFilePlan;
  readonly libraryDir: string;
  readonly roots: readonly string[];
  readonly bindings: ConversationBindingsMap;
}

/**
 * One layout of a conversation's files (#4392). It counts only when it proves it may: nothing
 * cleared or took over since it was asked for, and it is still allowed once written; if not, what
 * it wrote is removed and it reports nothing usable.
 */
export function createConversationLayOut(
  deps: ConversationFilesSyncDeps,
  state: {
    readonly plans: Map<string, HeldLayout>;
    readonly warmed: Map<string, { inputsKey: string; generation: number }>;
    readonly registry: ConversationFilesRegistry;
    readonly inFlight: Set<string>;
    readonly bindings: Map<string, ConversationBindingsMap>;
    readonly reserved: Map<string, Set<string>>;
  },
) {
  const { plans, warmed, registry, inFlight, bindings, reserved } = state;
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

  const removeQuietly = async (conversationId: string, event: string): Promise<void> => {
    try {
      await deps.store.clear(conversationId);
    } catch (error) {
      deps.log?.warn(event, { error: error instanceof Error ? error.name : "unknown" });
    }
  };

  /** False once nothing is recorded for it: an idle sweep removed it while this one waited. */
  const touch = async (conversationId: string): Promise<boolean> => {
    try {
      return (await deps.store.touch?.(conversationId, deps.nowMs?.() ?? Date.now())) !== false;
    } catch (error) {
      deps.log?.warn("agents.conversationFiles.touchFailed", {
        error: error instanceof Error ? error.name : "unknown",
      });
      return false;
    }
  };

  const layOut = async (
    request: LayoutRequest,
  ): Promise<{ libraryDir: string; documentCount: number } | null> => {
    const { conversationId, pairingId, mindId, scope } = request;
    const isStale = () => registry.generation(conversationId) !== request.generation;
    const abandoned = () => isStale() || request.superseded();
    const refused = () => request.allowed?.() === false;
    if (abandoned() || refused()) return null;
    // A clear's job ahead in the lane may have forgotten the owner the ask set.
    registry.own(conversationId, { mindId, pairingId });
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
        !request.warm &&
        held &&
        warmedNow?.inputsKey === inputsKey &&
        warmedNow.generation === request.generation &&
        !abandoned() &&
        (await touch(conversationId)) &&
        plans.get(conversationId) === held &&
        !abandoned()
      ) {
        return { libraryDir: held.libraryDir, documentCount: documents.length };
      }

      // Read in the lane, so no other layout of this conversation commits between this and the
      // commit below and a saved path keeps its Document (#4447).
      const mergedBindings = mergeConversationBindings(
        bindings.get(conversationId),
        target?.bindings,
      );
      const previousBindings = bindingsToRecord(mergedBindings);
      const mergedReserved = new Set<string>(reserved.get(conversationId) ?? []);
      for (const path of target?.reservedPaths ?? []) mergedReserved.add(path);
      const reservedPaths = mergedReserved.size > 0 ? [...mergedReserved] : undefined;

      let plannedDir = libraryDir;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        await maybeYield();
        if (abandoned() || refused()) return null;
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
          previousBindings,
          ...(reservedPaths && { reservedPaths }),
        });
        await maybeYield();
        if (abandoned() || refused()) return null;
        const nextBindings = updateDocumentBindings(mergedBindings, plan.entries);
        const items = buildConversationSyncItems(plan, readDocumentText, noteTexts);
        const synced = await deps.store.sync(
          conversationId,
          items,
          (sizes) => plan.renderIndex(sizes),
          plannedDir,
          deps.nowMs?.(),
          bindingsToRecord(nextBindings),
        );
        if (synced === undefined) {
          plans.delete(conversationId);
          return null;
        }
        if (synced.libraryDir !== plannedDir) {
          if (attempt === 0) {
            plannedDir = synced.libraryDir;
            continue;
          }
          throw new Error(
            `Mirrored library layout landed in ${synced.libraryDir}, expected ${plannedDir}.`,
          );
        }
        // A clear since it was asked for may have run before anything was written, so this
        // removes what it wrote, as it does once it is no longer allowed.
        if (!isStale() && !refused()) {
          bindings.set(conversationId, nextBindings);
          if (mergedReserved.size > 0) reserved.set(conversationId, mergedReserved);
          plans.set(conversationId, {
            plan,
            libraryDir: synced.libraryDir,
            roots,
            bindings: nextBindings,
          });
          await deps.afterLayout?.(conversationId);
        }
        if (isStale() || refused()) {
          plans.delete(conversationId);
          await removeQuietly(conversationId, "agents.conversationFiles.clearUnpublishedFailed");
          return null;
        }
        if (request.superseded()) return null;
        if (request.warm) warmed.set(conversationId, { inputsKey, generation: request.generation });
        return { libraryDir: synced.libraryDir, documentCount: documents.length };
      }
      throw new Error("Mirrored library layout did not settle on a folder.");
    } catch (error) {
      if (request.superseded()) return null;
      plans.delete(conversationId);
      warmed.delete(conversationId);
      bindings.delete(conversationId);
      reserved.delete(conversationId);
      await removeQuietly(conversationId, "agents.conversationFiles.clearAfterFailureFailed");
      throw error;
    } finally {
      inFlight.delete(conversationId);
    }
  };

  return layOut;
}
