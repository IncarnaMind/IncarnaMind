import type { Logger } from "../adapters";
import type { AgentActivity, AgentLaunch, AgentToolName, SearchScope } from "../api";
import { NOT_IN_A_FOLDER_ID } from "../api";
import {
  type AdmittedPairing,
  type AgentAccess,
  type AgentAccessDeps,
  documentsReadBy,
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
import type { ConversationReachSnapshot } from "./conversationFilesSync";
import { createConversationPreloadHooks } from "./preloadMeetingTranscript";
import { AgentRefusedError } from "./refusals";

/**
 * Computes the live reach snapshot for mirroring Documents and other Notes into a conversation
 * folder (#4392), matching pairing Folders, work walls, lent examples, and Note/turn Search scope.
 */
export function computeConversationReach(input: {
  admit(): AdmittedPairing;
  lendingIn(admitted: AdmittedPairing, mindId: string): AgentAccessDeps;
  mindId: string;
  chosenScope?: SearchScope | null;
  explicitScopeDocs?: readonly string[] | null;
}): ConversationReachSnapshot {
  try {
    const admitted = input.admit();
    const deps = input.lendingIn(admitted, input.mindId);
    const reached = reachedFolders(deps, admitted);
    const nothingShared = admitted.folderIds.length === 0;
    const readableAll = nothingShared
      ? new Set<string>()
      : documentsReadBy(deps, admitted, reached);
    const transcripts = new Set(deps.noteTranscripts().map((each) => each.documentId));
    let notSharedCount = 0;
    for (const doc of deps.liveDocuments()) {
      if (deps.citedOutside(doc.id) || transcripts.has(doc.id)) continue;
      if (!readableAll.has(doc.id)) notSharedCount += 1;
    }
    if (nothingShared) {
      return {
        nothingShared: true,
        documentIds: new Set(),
        mindIds: new Set(),
        notSharedCount,
      };
    }
    const chosen = input.chosenScope;
    const hasChosen =
      chosen !== undefined &&
      chosen !== null &&
      (chosen.folderIds.length > 0 || chosen.documentIds.length > 0 || chosen.tagIds.length > 0);
    const preferredDocs =
      input.explicitScopeDocs !== undefined && input.explicitScopeDocs !== null
        ? input.explicitScopeDocs
        : hasChosen
          ? (deps.noteSearchScope?.(input.mindId) ?? null)
          : null;
    const documentIds =
      preferredDocs !== null
        ? new Set(preferredDocs.filter((id) => readableAll.has(id)))
        : readableAll;
    const scopedFolders =
      hasChosen && chosen
        ? new Set(
            chosen.folderIds.flatMap((id) =>
              id === NOT_IN_A_FOLDER_ID
                ? reached.has(id)
                  ? [id]
                  : []
                : deps.foldersInside(id).filter((sub) => reached.has(sub)),
            ),
          )
        : null;
    const mindIds = new Set<string>();
    for (const mind of deps.minds()) {
      if (mind.id === input.mindId) continue;
      if (!pairingReaches(deps, admitted, mind, reached)) continue;
      if (scopedFolders !== null) {
        if (scopedFolders.size === 0) continue;
        const folderKey = mind.folderId ?? NOT_IN_A_FOLDER_ID;
        if (!scopedFolders.has(folderKey)) continue;
      }
      mindIds.add(mind.id);
    }
    return { nothingShared: false, documentIds, mindIds, notSharedCount };
  } catch (error) {
    if (error instanceof AgentRefusedError) {
      return { nothingShared: true, documentIds: new Set(), mindIds: new Set(), notSharedCount: 0 };
    }
    throw error;
  }
}

export function conversationLeaseFileOptions(enabled: boolean | undefined) {
  return enabled === true
    ? { conversationFiles: true as const, withheldToolRefusal: withheldConversationToolLine }
    : {};
}

export function createConversationFilesAgentHelpers<
  TIssued extends { launch: AgentLaunch; end(): Promise<void> },
>(deps: {
  conversationFiles?: boolean;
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
  return {
    toolsFor(pairingId: string): readonly AgentToolName[] {
      return conversationToolsFor(deps.clientOf(pairingId), {
        conversationFiles: deps.conversationFiles,
      });
    },

    conversationReach(
      pairingId: string,
      mindId: string,
      chosenScope?: SearchScope | null,
      explicitScopeDocs?: readonly string[] | null,
    ): ConversationReachSnapshot {
      return computeConversationReach({
        admit: () => deps.admissible(pairingId),
        lendingIn: deps.lendingIn,
        mindId,
        chosenScope,
        explicitScopeDocs,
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

    recordFilesClearFailed(pairingId: string): void {
      deps.record({
        pairingId,
        tool: "read_passages",
        summary: "",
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
        tools: conversationToolsFor(deps.clientOf(pairingId), {
          conversationFiles: deps.conversationFiles,
        }),
        ...(deps.conversationFiles && { conversationFiles: true }),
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
        ...createConversationPreloadHooks({
          getAccess: () => sharedAccess,
          createAccess: () => deps.createAccess(pairingId, runGrant),
          setAccess: (access: AgentAccess) => {
            sharedAccess = access;
          },
          prepareCheck: (access: AgentAccess, again?: boolean) =>
            deps.prepareCheckFor(access, pairingId, front.mindId, again),
          log: deps.log,
        }),
      };
    },
  };
}
