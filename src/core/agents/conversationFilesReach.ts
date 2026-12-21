import {
  folderScope,
  hasSearchScope,
  NO_SCOPE,
  resolveNoteConversationScope,
} from "../../shared/searchScope";
import type { Logger } from "../adapters";
import type { AgentActivity, AgentLaunch, AgentToolName, SearchScope } from "../api";
import {
  type AdmittedPairing,
  type AgentAccess,
  type AgentAccessDeps,
  documentsReadBy,
  filedReach,
  pairingReaches,
  reachedFolders,
} from "./access";
import {
  type ConversationHears,
  type ConversationRun,
  conversationToolsFor,
  type RunGrant,
} from "./askedChecks";
import { withheldConversationToolLine } from "./conversationFilesPrompt";
import { describeConversationScope } from "./conversationFilesScopeNotice";
import type { ConversationReachSnapshot } from "./conversationFilesSync";
import { createConversationPreloadHooks } from "./preloadMeetingTranscript";
import { AgentRefusedError } from "./refusals";

export interface ConversationReachOptions {
  chosenScope?: SearchScope | null;
  explicitScope?: SearchScope | null;
  allDocuments?: boolean;
  resolveScopeDocs?: (scope: SearchScope, mindId: string) => readonly string[] | null;
  folderHoldsDocument?: (folderId: string) => boolean;
  documentWallOf?: (documentId: string) => { wallId: string; byUser: boolean } | null;
}

/**
 * Computes the live reach snapshot for mirroring Documents and other Notes into a conversation
 * folder (#4392), matching pairing Folders, work walls, and the Note box's effective Search scope.
 */
export function computeConversationReach(
  input: {
    admit(): AdmittedPairing;
    lendingIn(admitted: AdmittedPairing, mindId: string): AgentAccessDeps;
    mindId: string;
  } & ConversationReachOptions,
): ConversationReachSnapshot {
  try {
    const admitted = input.admit();
    const deps = input.lendingIn(admitted, input.mindId);
    const reached = reachedFolders(deps, admitted);
    const lentDocs = deps.lent?.(admitted).documentIds;
    const nothingShared = admitted.folderIds.length === 0 && (!lentDocs || lentDocs.length === 0);
    const readableAll = nothingShared
      ? new Set<string>()
      : documentsReadBy(deps, admitted, reached);
    const noteTranscriptList = deps.noteTranscripts();
    const transcripts = new Set(noteTranscriptList.map((each) => each.documentId));
    const exampleDocs = new Set(
      deps.exampleNotes().flatMap((id) => deps.exampleDocuments(id) ?? []),
    );
    const folderIds = deps.folders().map((folder) => folder.id);
    const inUserFolders = new Set(folderIds.length === 0 ? [] : deps.documentsIn(folderIds));
    const liveDocs = deps.liveDocuments();
    let notSharedCount = 0;
    for (const doc of liveDocs) {
      if (
        deps.citedOutside(doc.id) ||
        transcripts.has(doc.id) ||
        (exampleDocs.has(doc.id) && !inUserFolders.has(doc.id))
      ) {
        continue;
      }
      if (!readableAll.has(doc.id)) notSharedCount += 1;
    }
    if (nothingShared) {
      return {
        nothingShared: true,
        documentIds: new Set(),
        mindIds: new Set(),
        notSharedCount,
        scopeNotice: null,
      };
    }
    const allMinds = deps.minds();
    const currentMind = allMinds.find((each) => each.id === input.mindId) ?? null;
    const folderId = currentMind?.folderId ?? null;
    const walledFolderId = folderId !== null ? deps.wallOf(folderId) : null;
    const ownTranscriptId =
      noteTranscriptList.find((each) => each.mindId === input.mindId)?.documentId ?? null;
    const folderHoldsDocument =
      folderId !== null &&
      (input.folderHoldsDocument
        ? input.folderHoldsDocument(folderId)
        : (() => {
            const inFolder = new Set(deps.documentsIn(deps.foldersInside(folderId)));
            return liveDocs.some((doc) => inFolder.has(doc.id));
          })());
    const chosen =
      input.explicitScope && hasSearchScope(input.explicitScope)
        ? input.explicitScope
        : (input.chosenScope ?? null);
    const exampleDocumentIds = deps.exampleDocuments(input.mindId) ?? undefined;
    const effectiveScope =
      input.allDocuments === true
        ? walledFolderId !== null
          ? folderScope(walledFolderId)
          : NO_SCOPE
        : resolveNoteConversationScope({
            chosen,
            folderId,
            folderHoldsDocument,
            walledFolderId,
            ownTranscriptId,
            exampleDocumentIds,
            wallOfFolder: (id) => deps.wallOf(id),
            documentWallOf: input.documentWallOf,
          });
    const scopeNotice = describeConversationScope(effectiveScope, walledFolderId, deps);
    const scoped = hasSearchScope(effectiveScope);
    const ownNoteReachable =
      currentMind !== null && filedReach(deps, admitted, currentMind, reached);
    const ownTranscriptAllowed =
      ownTranscriptId !== null && (readableAll.has(ownTranscriptId) || ownNoteReachable);
    let documentIds: Set<string>;
    if (!scoped) {
      documentIds = new Set(readableAll);
    } else {
      const resolved = input.resolveScopeDocs
        ? (input.resolveScopeDocs(effectiveScope, input.mindId) ?? [])
        : (deps.noteSearchScope?.(input.mindId) ?? []);
      documentIds = new Set(resolved.filter((id) => readableAll.has(id)));
    }
    if (ownTranscriptId !== null && ownTranscriptAllowed) {
      documentIds.add(ownTranscriptId);
    }
    // Other Notes follow the same effective scope as Documents (#4392): Folder scope takes Notes in
    // those Folders and sub-Folders; Documents/Tag scope takes none; All Documents takes all shared.
    const mindIds = new Set<string>();
    if (!scoped || effectiveScope.folderIds.length > 0) {
      const allowedFolders = scoped
        ? new Set(effectiveScope.folderIds.flatMap((id) => deps.foldersInside(id)))
        : null;
      for (const mind of allMinds) {
        if (mind.id === input.mindId) continue;
        if (!pairingReaches(deps, admitted, mind, reached)) continue;
        if (
          allowedFolders !== null &&
          (mind.folderId === null || !allowedFolders.has(mind.folderId))
        ) {
          continue;
        }
        mindIds.add(mind.id);
      }
    }
    return {
      nothingShared: false,
      documentIds,
      mindIds,
      notSharedCount,
      scopeNotice,
      ownTranscriptId: ownTranscriptId !== null && ownTranscriptAllowed ? ownTranscriptId : null,
      ownNoteReachable,
    };
  } catch (error) {
    if (error instanceof AgentRefusedError) {
      return {
        nothingShared: true,
        documentIds: new Set(),
        mindIds: new Set(),
        notSharedCount: 0,
        scopeNotice: null,
      };
    }
    throw error;
  }
}

export function conversationLeaseFileOptions() {
  return { withheldToolRefusal: withheldConversationToolLine };
}

export function createConversationFilesAgentHelpers<
  TIssued extends { launch: AgentLaunch; end(): Promise<void> },
>(deps: {
  admissible(pairingId: string): AdmittedPairing;
  lendingIn(admitted: AdmittedPairing, mindId: string): AgentAccessDeps;
  record(entry: Omit<AgentActivity, "id" | "at">): void;
  clientOf(pairingId: string): string | null | undefined;
  grantFor(pairingId: string, grant: RunGrant, access: () => AgentAccess): TIssued;
  createAccess(pairingId: string, grant: RunGrant): AgentAccess;
  prepareCheckFor(
    access: AgentAccess,
    pairingId: string,
    mindId: string,
    again?: boolean,
  ): Promise<string | null>;
  log: Logger;
}) {
  const reportedClearFailedPaths = new Set<string>();
  return {
    toolsFor(pairingId: string): readonly AgentToolName[] {
      return conversationToolsFor(deps.clientOf(pairingId));
    },

    conversationReach(
      pairingId: string,
      mindId: string,
      options?: ConversationReachOptions,
    ): ConversationReachSnapshot {
      return computeConversationReach({
        admit: () => deps.admissible(pairingId),
        lendingIn: deps.lendingIn,
        mindId,
        ...options,
      });
    },

    recordFileRead(pairingId: string, documentId: string, name: string): void {
      if (!documentId) return;
      deps.record({
        pairingId,
        tool: "read_passages",
        summary: name,
        outcome: "done",
        problem: null,
        count: 1,
        documentIds: [documentId],
        effects: [{ action: "read", scope: { kind: "documents" } }],
        request: null,
        durationMs: 0,
      });
    },

    recordFilesClearFailed(pairingId: string, folderPath?: string): void {
      const path = folderPath?.trim() ?? "";
      if (path) {
        const key = `${pairingId}\0${path}`;
        if (reportedClearFailedPaths.has(key)) return;
        reportedClearFailedPaths.add(key);
      }
      deps.record({
        pairingId,
        tool: null,
        summary: path,
        outcome: "failed",
        problem: "files-clear-failed",
        count: null,
        documentIds: [],
        effects: [],
        request: null,
        durationMs: 0,
      });
    },

    conversationGrant(
      pairingId: string,
      front: ConversationRun["front"],
      hears: ConversationHears = {},
    ) {
      let version: string | null = null;
      let model: string | null = null;
      let partDelivery = false;
      const runGrant: ConversationRun = {
        kind: "conversation",
        tools: conversationToolsFor(deps.clientOf(pairingId)),
        programVersion: () => version,
        reportedModel: () => model,
        partDeliveryVerified: () => partDelivery,
        front,
        ...hears,
      };
      let sharedAccess: AgentAccess | null = null;
      const issued = deps.grantFor(
        pairingId,
        runGrant,
        () => (sharedAccess ??= deps.createAccess(pairingId, runGrant)),
      );
      return {
        ...issued,
        setProgramVersion: (reported: string | null) => {
          version = reported;
        },
        programVersion: () => version,
        setModel: (reported: string | null) => {
          model = reported;
        },
        setPartDelivery: (verified: boolean) => {
          partDelivery = verified;
        },
        landReplyWriting: (...args: Parameters<NonNullable<AgentAccess["landReplyWriting"]>>) => {
          if (!sharedAccess) sharedAccess = deps.createAccess(pairingId, runGrant);
          return sharedAccess.landReplyWriting
            ? sharedAccess.landReplyWriting(...args)
            : Promise.reject(new AgentRefusedError("invalid", "Reply writing is unavailable."));
        },
        ...createConversationPreloadHooks({
          getAccess: () => sharedAccess,
          createAccess: () => deps.createAccess(pairingId, runGrant),
          setAccess: (access: AgentAccess) => {
            sharedAccess = access;
          },
          mindId: front.mindId,
          prepareCheck: (access: AgentAccess, again?: boolean) =>
            deps.prepareCheckFor(access, pairingId, front.mindId, again),
          log: deps.log,
        }),
      };
    },
  };
}
