import type { Logger } from "../adapters";
import type { AgentToolName, NoteDoing, NoteStep, SearchScope } from "../api";
import type { ConversationFileLookup } from "./conversationFilesPlan";
import type { ConversationFilesPromptOptions } from "./conversationFilesPrompt";
import {
  type ConversationFilesTurnHooks,
  conversationInstructions,
} from "./conversationFilesReply";
import type { OwnAiProgress } from "./ownAiProgress";
import { FILE_READ_EVENT_CLIENTS, type RunReadTracker } from "./readCoverage";

export {
  clearMindConversationFiles,
  clearPairingAfterStop,
  clearPairingConversationFiles,
  clearPairingFilesWithRetry,
  conversationFilesCleanup,
} from "./conversationFilesCleanup";
export {
  type ConversationFilesCleaner,
  type ConversationFilesTurnHooks,
  conversationInstructions,
  conversationPrompt,
  previewTurnReply,
  resolveTurnReply,
  safeFinalizeTurnReading,
} from "./conversationFilesReply";

export interface MirroredTurnTarget {
  steps: NoteStep[];
  doing: NoteDoing | null;
  tracker: RunReadTracker;
  readDocIds: Set<string>;
  found: Set<string>;
  calledSince: boolean;
}

interface TurnFileReadState {
  readingUnknown: boolean;
  opaqueActivity: boolean;
  recordedDocs: Set<string>;
}

/**
 * Maps program file-read steps targeting `<conversation>/library/` into clean Document/Note/Index
 * `call` steps (showing Document names, never paths), updates reading coverage and Activity, and
 * tracks when opaque commands or programs without file-read events require `"unknown"` coverage.
 */
export function createMirroredStepTracker<TTurn extends MirroredTurnTarget>(deps: {
  files: ConversationFilesTurnHooks | undefined;
  client: string;
  conversationId: string;
  pairingId: string;
  ownSteps: Map<string, { step: Extract<NoteStep, { kind: "own" }>; of: TTurn }>;
  noteRead(documentIds: readonly string[]): void;
  doingCall(of: TTurn, tool: AgentToolName, summary: string, documentIds?: readonly string[]): void;
  keepsDoing(of: TTurn): boolean;
  remainingDoing(of: TTurn): NoteDoing | null;
}) {
  const byTurn = new WeakMap<TTurn, TurnFileReadState>();
  const mirrored = new Map<
    string,
    {
      step: Extract<NoteStep, { kind: "call" | "libraryIndex" }>;
      of: TTurn;
      target: ConversationFileLookup;
    }
  >();

  const stateOf = (of: TTurn): TurnFileReadState => {
    let state = byTurn.get(of);
    if (!state) {
      state = { readingUnknown: false, opaqueActivity: false, recordedDocs: new Set() };
      byTurn.set(of, state);
    }
    return state;
  };

  const lookupStep = (step: OwnAiProgress): ConversationFileLookup | null => {
    if (!deps.files || step.kind !== "own" || step.action.kind !== "read") return null;
    return deps.files.lookup(deps.conversationId, step.action.value, {
      allowRelative: step.action.inFolder === true,
    });
  };

  const buildMirroredStep = (
    target: ConversationFileLookup,
  ): Extract<NoteStep, { kind: "call" | "libraryIndex" }> => {
    if (target.kind === "document") {
      return {
        kind: "call",
        tool: "read_passages",
        summary: target.name,
        documentId: target.documentId,
        documentIds: [target.documentId],
        going: true,
      };
    }
    if (target.kind === "note") {
      return {
        kind: "call",
        tool: "read_mind",
        summary: target.title,
        mindId: target.mindId,
        going: true,
      };
    }
    return { kind: "libraryIndex", going: true };
  };

  return {
    isMirroredRead(step: OwnAiProgress): boolean {
      return lookupStep(step) !== null;
    },

    handleOwn(now: TTurn, step: Extract<OwnAiProgress, { kind: "own" }>): boolean {
      if (!deps.files) return false;
      const existing = mirrored.get(step.id);
      const target = existing?.target ?? lookupStep(step);
      if (!target) {
        if (!step.preview && step.state !== "dropped" && step.conversationOnly !== true) {
          const st = stateOf(now);
          st.opaqueActivity = true;
          if (step.action.kind !== "read" || !step.action.inFolder) {
            st.readingUnknown = true;
          } else {
            now.tracker.recordDocumentTool();
          }
        }
        return false;
      }
      if (step.state === "dropped") {
        if (existing) {
          const idx = existing.of.steps.indexOf(existing.step);
          if (idx >= 0) existing.of.steps.splice(idx, 1);
          mirrored.delete(step.id);
        }
        return true;
      }
      let entry = existing;
      if (!entry) {
        const mappedStep = buildMirroredStep(target);
        const priorOwn = deps.ownSteps.get(step.id);
        if (priorOwn) {
          const idx = priorOwn.of.steps.indexOf(priorOwn.step);
          if (idx >= 0) priorOwn.of.steps[idx] = mappedStep;
          else priorOwn.of.steps.push(mappedStep);
          deps.ownSteps.delete(step.id);
          entry = { step: mappedStep, of: priorOwn.of, target };
        } else {
          now.steps.push(mappedStep);
          entry = { step: mappedStep, of: now, target };
        }
        mirrored.set(step.id, entry);
      }
      if (step.preview) {
        entry.step.going = true;
        return true;
      }
      if (step.state === "going") {
        entry.step.going = true;
        if (entry.of === now) {
          if (entry.step.kind === "call") {
            deps.doingCall(now, entry.step.tool, entry.step.summary, entry.step.documentIds);
          } else {
            now.doing = { kind: "libraryIndex" };
          }
        }
      } else if (step.state === "done" || step.state === "failed" || step.state === "refused") {
        delete entry.step.going;
        if (step.state === "failed" || step.state === "refused") entry.step.done = false;
        if (step.state === "done") {
          const st = stateOf(entry.of);
          if (target.kind === "document") {
            entry.of.readDocIds.add(target.documentId);
            entry.of.found.add(target.documentId);
            entry.of.tracker.recordRead({
              documentId: target.documentId,
              contentHash: target.contentHash,
              totalParts: 1,
              whole: true,
            });
            deps.noteRead([target.documentId]);
            if (!st.recordedDocs.has(target.documentId)) {
              st.recordedDocs.add(target.documentId);
              deps.files.recordFileRead(deps.pairingId, target.documentId, target.name);
            }
          } else if (target.kind === "note") {
            entry.of.tracker.recordNoteTool(true);
          } else {
            entry.of.tracker.recordListedDocuments();
          }
        }
        if (entry.of === now && !deps.keepsDoing(now)) {
          now.doing = deps.remainingDoing(now);
        }
      }
      return true;
    },

    readingFlags(of: TTurn): { readingUnknown?: boolean; opaqueActivity?: boolean } {
      if (!deps.files) return {};
      const st = byTurn.get(of);
      const readingUnknown =
        !FILE_READ_EVENT_CLIENTS.has(deps.client) || st?.readingUnknown === true;
      return {
        ...(readingUnknown && { readingUnknown: true }),
        ...(st?.opaqueActivity && { opaqueActivity: true }),
      };
    },
  };
}

export interface SentFilesEntry {
  mindId: string;
  scope?: SearchScope;
  filesDir?: string;
  filesUnavailable?: boolean;
}

/** Builds `beforeSend`/`onBeforeSendFailed` hooks for `createSentHanding` when files mode is on. */
export function sentFilesHooks<E extends SentFilesEntry>(
  filesHooks: ConversationFilesTurnHooks | undefined,
  conversationId: string,
  pairingId: string,
): { beforeSend?: (entry: E) => Promise<void>; onBeforeSendFailed?: (entry: E) => void } {
  if (!filesHooks) return {};
  return {
    beforeSend: async (entry) => {
      const prepared = await filesHooks.prepare(
        conversationId,
        pairingId,
        entry.mindId,
        entry.scope,
      );
      entry.filesDir = prepared?.libraryDir;
      entry.filesUnavailable = false;
    },
    onBeforeSendFailed: (entry) => {
      entry.filesDir = undefined;
      entry.filesUnavailable = true;
    },
  };
}

/** Builds the `lookupFile` and `libraryDir` grant hooks for a conversation turn. */
export function filesTurnHears(
  filesHooks: ConversationFilesTurnHooks | undefined,
  conversationId: string,
): {
  lookupFile?: (rawPath: string) => ConversationFileLookup | null;
  libraryDir?: () => string | null;
} {
  if (!filesHooks) return {};
  return {
    lookupFile: (rawPath) => filesHooks.lookup(conversationId, rawPath),
    libraryDir: () => filesHooks.libraryDir(conversationId),
  };
}

/** Prepares mirrored files before a turn, catching and logging failures so the turn degrades cleanly. */
export async function prepareTurnFiles(
  filesHooks: ConversationFilesTurnHooks | undefined,
  conversationId: string,
  pairingId: string,
  mindId: string,
  scope: SearchScope | undefined,
  log: Logger,
): Promise<ConversationFilesPromptOptions> {
  if (!filesHooks) return {};
  try {
    const prepared = await filesHooks.prepare(conversationId, pairingId, mindId, scope);
    return { libraryDir: prepared?.libraryDir, filesUnavailable: false };
  } catch (error) {
    log.warn("agents.ownAiConversation.filesPrepareFailed", {
      error: error instanceof Error ? error.name : "unknown",
    });
    return { filesUnavailable: true };
  }
}

export function sentFilesPromptOpts(
  filesHooks: ConversationFilesTurnHooks | undefined,
  conversationId: string,
  entry: SentFilesEntry,
): ConversationFilesPromptOptions {
  return {
    libraryDir: entry.filesDir ?? filesHooks?.libraryDir(conversationId) ?? undefined,
    filesUnavailable: entry.filesUnavailable,
  };
}

/** Holds per-run mirrored-file options (`libraryDir`, `filesUnavailable`) and prepares before turns. */
export function createTurnFilesSession(
  ctx: {
    conversationFiles?: ConversationFilesTurnHooks;
    language?: () => string | null;
    log: Logger;
  },
  conversationId: string,
  pairingId: string,
  initialMindId: string,
  initialScope: SearchScope | undefined,
) {
  const filesHooks = ctx.conversationFiles;
  let opts: ConversationFilesPromptOptions = {
    libraryDir: filesHooks?.libraryDir(conversationId) ?? undefined,
    filesUnavailable: false,
  };
  let activeScopeKey = filesHooks?.scopeKey(pairingId, initialMindId, initialScope) ?? null;
  return {
    instructions: () => conversationInstructions(ctx.language?.() ?? null, filesHooks, opts),
    opts: () => opts,
    sameScope: (entryMindId: string, entryScope: SearchScope | undefined): boolean =>
      !filesHooks || activeScopeKey === filesHooks.scopeKey(pairingId, entryMindId, entryScope),
    async prepare(mindId: string, scope: SearchScope | undefined, onUnavailable: () => void) {
      if (!filesHooks) return;
      activeScopeKey = filesHooks.scopeKey(pairingId, mindId, scope);
      opts = await prepareTurnFiles(filesHooks, conversationId, pairingId, mindId, scope, ctx.log);
      if (opts.filesUnavailable) onUnavailable();
    },
  };
}
