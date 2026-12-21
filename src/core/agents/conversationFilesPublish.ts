import type { UnitText } from "../../shared/units";
import type { Logger } from "../adapters";
import type { SearchScope, TranscriptSpeakers } from "../api";
import { createSliceYielder } from "../sliceYielder";
import type { ConversationFilesAdapter } from "./conversationFilesAdapter";
import { syncItemsOf } from "./conversationFilesAssemble";
import type { createKeptBindings } from "./conversationFilesBindingsKept";
import { relPathBudgetFor } from "./conversationFilesFormat";
import {
  type ConversationFilesGatherDeps,
  type ConversationReachSnapshot,
  conversationFilesInputsKey,
  documentTextOf,
  gatherConversationFiles,
} from "./conversationFilesGather";
import { copyTextInPages } from "./conversationFilesPagedText";
import {
  bindingsToRecord,
  bindingsWithEarlier,
  type ConversationBindingsMap,
  foldFileKey,
} from "./conversationFilesPaths";
import {
  CONVERSATION_LIBRARY_DIR,
  type ConversationFilePlan,
  planConversationFiles,
} from "./conversationFilesPlan";
import type { ConversationFilesRegistry } from "./conversationFilesRegistry";
import { entryLeft, leftReach } from "./conversationFilesTakenAway";
import type { FilesWork } from "./conversationFilesWork";

export interface ConversationFilesSyncDeps extends ConversationFilesGatherDeps {
  readonly store: ConversationFilesAdapter;
  readUnits(documentId: string): readonly UnitText[];
  currentDocumentHash?(documentId: string): string | null;
  speakersOf?(documentId: string): TranscriptSpeakers | null;
  readFallbackPassages?(
    documentId: string,
  ): readonly { page?: number | null; text: string; contentHash?: string }[];
  nowMs?(): number;
  afterLayout?(conversationId: string): Promise<void>;
  /** Aborted once the files start closing: a layout under way stops at its next step (#1741). */
  closing?: AbortSignal;
  /** Tracks layouts and clears from their start so `core.close()` waits for them (#1741). */
  filesWork?: FilesWork;
  /** Conversations with a request running now. */
  activeConversationIds?(): ReadonlySet<string>;
  log?: Logger;
}

export interface LayoutRequest {
  readonly conversationId: string;
  readonly pairingId: string;
  readonly mindId: string;
  readonly scope: SearchScope | undefined;
  /** A request that widens the files to every shared Document. */
  readonly allDocuments?: boolean;
  /** The registry's mark when it was asked for: a clear since cancels it. */
  readonly generation: number;
  readonly warm: boolean;
  /** When the User last used it, recorded with the copies; the idle sweep goes by it. */
  readonly usedAt: number | undefined;
  /** A newer request took over; what was written stays for it. */
  superseded(): boolean;
  /** Whether it may still be laid out at all; once it may not, what it wrote is removed. */
  allowed?(): boolean;
}

/** A layout a removal stopped: it published nothing and runs again behind that removal (#4392). */
export const LAYOUT_STOPPED: unique symbol = Symbol("layout stopped");

export interface HeldLayout {
  readonly plan: ConversationFilePlan;
  readonly libraryDir: string;
  readonly roots: readonly string[];
  readonly pairingId: string;
  readonly mindId: string;
  readonly scope: SearchScope | undefined;
  readonly usedAt: number | undefined;
  readonly bindings: ConversationBindingsMap;
  /** Copies whose earlier version stayed on disk, by folded path: theirs is in `bindings`. */
  readonly earlier?: ReadonlySet<string>;
  /** Recording Meetings' confirmed text as laid out for this plan (#4883). */
  readonly liveTexts?: ReadonlyMap<string, string>;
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
    readonly kept: ReturnType<typeof createKeptBindings>;
  },
) {
  const { plans, warmed, registry, inFlight, kept } = state;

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

  /**
   * Which files of a stopped layout its program may still read, by the reach read again when the
   * write stops: a copy it wrote of what was taken away is not left for the run after (#4392).
   */
  const readableOf = (
    plan: ConversationFilePlan,
    planned: ConversationReachSnapshot,
    reachNow: () => ConversationReachSnapshot,
  ) => {
    const now = reachNow();
    const entries = new Map(plan.entries.map((entry) => [entry.relPath, entry]));
    return (relPath: string) => {
      const entry = entries.get(relPath);
      return !entry || !entryLeft(entry, planned, now);
    };
  };

  const layOut = async (
    request: LayoutRequest,
  ): Promise<{ libraryDir: string; documentCount: number } | null | typeof LAYOUT_STOPPED> => {
    const { conversationId, pairingId, mindId, scope, allDocuments, usedAt } = request;
    const isStale = () => registry.generation(conversationId) !== request.generation;
    const refused = () => request.allowed?.() === false;
    if (isStale() || request.superseded() || refused()) return null;
    // A clear's job ahead in the lane may have forgotten the owner the ask set.
    registry.own(conversationId, { mindId, pairingId });
    inFlight.add(conversationId);
    const run = registry.startRun(conversationId, { mindId, pairingId });
    const closing = () => deps.closing?.aborted === true;
    const abandoned = () => isStale() || request.superseded() || run.stopped || closing();
    /** What a layout that stops here reports: stopped by a removal, or not wanted any more. */
    const ended = () =>
      run.stopped && !isStale() && !request.superseded() && !refused() && !closing()
        ? LAYOUT_STOPPED
        : null;
    try {
      const target = await deps.store.resolveTarget?.(conversationId);
      if (abandoned()) return ended();
      const libraryDir = target?.libraryDir ?? CONVERSATION_LIBRARY_DIR;
      const roots = target
        ? [...new Set([target.conversationDir, target.realConversationDir].filter((p) => p !== ""))]
        : [];
      const maybeYield = createSliceYielder();

      const inputs = await gatherConversationFiles(
        deps,
        pairingId,
        mindId,
        scope,
        allDocuments,
        maybeYield,
        abandoned,
      );
      if (!inputs) return ended();
      const { reach, folders, documents, unreadyDocuments, notes, noteTexts, liveTexts } = inputs;
      const reachNow = () => deps.reach(pairingId, mindId, scope, allDocuments);
      run.documentIds = new Set([...documents, ...unreadyDocuments].map((each) => each.id));
      run.mindIds = new Set(notes.map((each) => each.id));
      registry.stopIfTaken(conversationId, run);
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
      const bindings = kept.before(conversationId, target);
      const previousBindings = bindingsToRecord(bindings.merged);
      const { reservedPaths } = bindings;

      let plannedDir = libraryDir;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        await maybeYield();
        if (abandoned() || refused()) return ended();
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
          scopeNotice: reach.scopeNotice,
          ownTranscriptId: reach.ownTranscriptId,
          pendingOwnTranscript: inputs.pendingOwnTranscript,
          previousBindings,
          ...(reservedPaths && { reservedPaths }),
        });
        await maybeYield();
        if (abandoned() || refused()) return ended();
        const nextBindings = bindings.next(plan.entries);
        const items = syncItemsOf(
          plan,
          (entry) =>
            entry.kind === "document"
              ? (liveTexts.get(entry.documentId) ??
                documentTextOf(deps, entry.documentId, entry.notRead))
              : (noteTexts.get(entry.mindId) ?? ""),
          (entry, pace) =>
            liveTexts.has(entry.documentId)
              ? Promise.resolve(undefined)
              : copyTextInPages(deps, entry, pace, () => {
                  run.stopped = true;
                }),
        );
        // Taken away while this was planned: never written, laid out again with the reach now.
        if (leftReach(plan.entries, reach, reachNow())) {
          run.stopped = true;
          return ended();
        }
        const synced = await deps.store.sync(
          conversationId,
          items,
          (sizes) => plan.renderIndex(sizes),
          plannedDir,
          usedAt,
          bindingsToRecord(nextBindings),
          { stopped: () => run.stopped, readable: () => readableOf(plan, reach, reachNow) },
        );
        if (synced === undefined) {
          // Stopped, the copies last published stay with their plan, for the removal to narrow.
          if (run.stopped && !isStale()) return ended();
          // A closing store writes nothing and says so with no result: no folder to hand on (#1741).
          if (closing()) return null;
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
        if (!isStale() && !refused() && !closing()) {
          const laidBindings = bindingsWithEarlier(nextBindings, bindings.merged, synced.kept);
          kept.keep(conversationId, laidBindings, bindings.reserved);
          plans.set(conversationId, {
            plan,
            libraryDir: synced.libraryDir,
            roots,
            pairingId,
            mindId,
            scope,
            usedAt,
            bindings: laidBindings,
            ...(synced.kept?.length && {
              earlier: new Set(
                synced.kept.map((each) => foldFileKey(`${synced.libraryDir}/${each}`)),
              ),
            }),
            ...(liveTexts.size > 0 && { liveTexts }),
          });
          await deps.afterLayout?.(conversationId);
        }
        if (closing()) return null;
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
      if (request.superseded() || closing()) return null;
      plans.delete(conversationId);
      warmed.delete(conversationId);
      kept.forget(conversationId);
      await removeQuietly(conversationId, "agents.conversationFiles.clearAfterFailureFailed");
      throw error;
    } finally {
      registry.endRun(conversationId, run);
      inFlight.delete(conversationId);
    }
  };

  return layOut;
}
