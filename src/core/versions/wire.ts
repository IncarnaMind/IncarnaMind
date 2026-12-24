import { randomUUID } from "node:crypto";
import type {
  AgentNoteChange,
  CheckItem,
  CheckItemState,
  DeckRestored,
  Document,
  DocumentVersionText,
} from "../api";
import type { KeptDeck } from "../decks/kept";
import { type DeckPlaceDeps, restoreKept } from "../decks/places";
import type { DeckSittings } from "../decks/sittings";
import type { Database } from "../storage";
import {
  citedCountsForDocument,
  extractDocxPages,
  mindCheckState,
  readVersionFile,
  removeVersionFile,
  writeVersionFile,
} from "./adapters";
import { createVersions, type VersionsDeps } from "./index";
import type { VersionTarget } from "./types";

export function refreshNoteOutput(
  db: Database,
  mindId: string,
  turnId: string,
  snapshot: Uint8Array,
  at: string,
  notify: () => void,
): void {
  db.run(
    "UPDATE ai_outputs SET snapshot = ?, updated_at = ? WHERE kind = 'note' AND target_id = ? AND turn_id = ? AND deleted_at IS NULL",
    [snapshot, at, mindId, turnId],
  );
  notify();
}

/** Wraps `aiOutputs` so Note turns also record an attributed checkpoint for the version list. */
export function withNoteCheckpoints<
  T extends {
    recordNoteOutput(input: {
      mindId: string;
      agent: string;
      pairingId: string;
      conversationId: string;
      turnId: string;
      waitingCount?: number;
      snapshot?: Uint8Array | null;
      requests?: readonly string[];
    }): void;
  },
>(
  outputs: T,
  saveAiCheckpoint: (
    mindId: string,
    provenance: {
      actorKind: "ai";
      agent: string;
      pairingId: string;
      conversationId: string;
      turnId: string;
    },
    snapshot: Uint8Array | null,
    requests: readonly string[],
  ) => void,
): T {
  return {
    ...outputs,
    recordNoteOutput(input) {
      outputs.recordNoteOutput(input);
      // Staged edits keep their accepted snapshot in ai_outputs; do not hide it behind a pending live checkpoint.
      if (input.waitingCount && input.waitingCount > 0) return;
      saveAiCheckpoint(
        input.mindId,
        {
          actorKind: "ai",
          agent: input.agent,
          pairingId: input.pairingId,
          conversationId: input.conversationId,
          turnId: input.turnId,
        },
        input.snapshot ?? null,
        input.requests ?? [],
      );
    },
  };
}

/** A connected agent's change to a Note, outside a conversation, is a version of its own (#5078). */
export function withAgentVersion(
  emit: (event: "agents.noteChanged", change: AgentNoteChange) => void,
  saveAiCheckpoint: (
    mindId: string,
    provenance: { actorKind: "ai"; agent: string; pairingId: string; request: string },
    snapshot: null,
    requests: readonly string[],
  ) => void,
) {
  return (change: AgentNoteChange, version?: { pairingId: string; request: string }): void => {
    emit("agents.noteChanged", change);
    if (!version) return;
    const { mindId, agent } = change;
    saveAiCheckpoint(mindId, { actorKind: "ai", agent, ...version }, null, [version.request]);
  };
}

function trackDeckEdit<
  T extends { kind: string; documentId?: string; contentHash?: string; saved?: { kind: string } },
>(
  promise: Promise<T>,
  record: (input: { documentId: string; contentHash: string; actorKind: "user" }) => void,
): Promise<T> {
  return promise.then((result) => {
    if (
      result.kind === "saved" &&
      result.saved?.kind === "file" &&
      result.documentId &&
      result.contentHash
    ) {
      try {
        record({
          documentId: result.documentId,
          contentHash: result.contentHash,
          actorKind: "user",
        });
      } catch (error) {
        console.error("Failed to record deck version provenance:", error);
      }
    }
    return result;
  });
}

function trackDeckProposalAccept<
  T extends { documentId: string; contentHash: string; saved: { kind: string } },
>(
  proposal: { agentName: string; pairingId: string; summary: string } | null | undefined,
  promise: Promise<T>,
  record: (input: {
    documentId: string;
    contentHash: string;
    actorKind: "ai";
    agent: string;
    pairingId: string;
    request: string;
  }) => void,
): Promise<T> {
  return promise.then((result) => {
    if (proposal && result.saved.kind === "file") {
      try {
        record({
          documentId: result.documentId,
          contentHash: result.contentHash,
          actorKind: "ai",
          agent: proposal.agentName,
          pairingId: proposal.pairingId,
          request: proposal.summary,
        });
      } catch (error) {
        console.error("Failed to record deck proposal provenance:", error);
      }
    }
    return result;
  });
}

export interface CoreVersionsWireInput {
  db: Database;
  dataDir: string;
  now(): string;
  writableMind(mindId: unknown): { id: string };
  minds: { get(id: string): { updatedAt: string } };
  documents: {
    get(id: string): Document;
    check(path: string): Promise<unknown>;
    readVersionText(input: {
      documentId: string;
      contentHash: string;
      pageFrom: null;
      pageTo: null;
    }): DocumentVersionText | null;
  };
  content: VersionsDeps["content"];
  checkpoints: VersionsDeps["checkpoints"];
  canvases: VersionsDeps["canvases"];
  handedFiles: VersionsDeps["handedFiles"];
  keptDecks: VersionsDeps["keptDecks"];
  deckPlaces: DeckPlaceDeps;
  deckSittings: DeckSittings;
  handOver: { inTurn<T>(run: () => Promise<T>): Promise<T> };
  readDeck(documentId: string): Promise<Uint8Array>;
  writingDeck<T>(promise: Promise<T>): Promise<T>;
  checkStates(items: CheckItem[]): CheckItemState[];
  emitChanged(target: VersionTarget): void;
}

/** Builds the unified versions service from core's stores with host file adapters already wired. */
export function wireCoreVersions(c: CoreVersionsWireInput) {
  const restoreKeptDeck = (input: { documentId?: unknown; keptId?: unknown; shown?: unknown }) =>
    c.writingDeck(
      c.deckSittings
        .inDocumentTurn(String(input?.documentId), () =>
          restoreKept(c.deckPlaces, c.readDeck, {
            documentId: input?.documentId,
            keptId: input?.keptId,
            shown: input?.shown,
          }),
        )
        .then((restored: DeckRestored) => {
          c.deckSittings.endOn(restored.documentId);
          return restored;
        }),
    );
  const service = createVersions({
    db: c.db,
    dataDir: c.dataDir,
    now: c.now,
    newId: () => randomUUID(),
    requireMind: (mindId) => c.writableMind(mindId).id,
    mindUpdatedAt: (mindId) => c.minds.get(mindId).updatedAt,
    content: c.content,
    checkpoints: c.checkpoints,
    canvases: c.canvases,
    handedFiles: c.handedFiles,
    keptDecks: c.keptDecks,
    document: (documentId) => c.documents.get(documentId),
    readDeck: c.readDeck,
    readFile: readVersionFile,
    writeFile: (path, bytes) => writeVersionFile(path, bytes, c.now),
    removeFile: removeVersionFile,
    readAgain: (path) => c.documents.check(path),
    restoreKeptDeck,
    readVersionText: (documentId, contentHash) =>
      c.documents.readVersionText({ documentId, contentHash, pageFrom: null, pageTo: null }),
    extractDocxText: extractDocxPages,
    inHandOverTurn: (run) => c.handOver.inTurn(run),
    citedCounts: (documentId) => citedCountsForDocument(c.db, c.content, documentId),
    checkStateForMind: (mindId) => mindCheckState(c.content, mindId),
    checkStates: c.checkStates,
    changed: c.emitChanged,
  });
  const keptDeckStates = async (documentId: unknown) => {
    if (typeof documentId !== "string") return { sitting: null, first: null };
    const state = (kept: KeptDeck | null) =>
      kept && { id: kept.id, keptAt: kept.keptAt, contentHash: kept.contentHash };
    const sitting = c.keptDecks.ofSitting(documentId);
    const first = c.keptDecks.firstOf(documentId);
    return {
      sitting: state(sitting),
      first: first && first.contentHash !== sitting?.contentHash ? state(first) : null,
    };
  };
  const deckApi = {
    editDeck: (input: Parameters<DeckSittings["edit"]>[0]) =>
      c.writingDeck(trackDeckEdit(c.deckSittings.edit(input), service.recordDeckActor)),
    undoDeckEdit: (sittingId: unknown, stepId: unknown) =>
      c.writingDeck(c.deckSittings.undo(sittingId, stepId)),
    redoDeckEdit: (sittingId: unknown, stepId: unknown) =>
      c.writingDeck(c.deckSittings.redo(sittingId, stepId)),
    saveDeckCopy: (sittingId: unknown) => c.writingDeck(c.deckSittings.saveCopy(sittingId)),
    saveDeckCopyUnasked: (sittingId: unknown) =>
      c.writingDeck(c.deckSittings.saveCopy(sittingId, true)),
    retryDeckEdit: (sittingId: unknown) => c.writingDeck(c.deckSittings.retry(sittingId)),
    closeDeckSitting: async (sittingId: unknown) => c.deckSittings.close(sittingId),
    keptDeckStates,
    restoreKeptDeck: (input?: { documentId?: unknown; keptId?: unknown; shown?: unknown }) =>
      restoreKeptDeck(input ?? {}),
    deckChangesWaiting: () => c.deckSittings.waitingAll(),
    deckChangeWaiting: async (documentId: unknown) => c.deckSittings.waitingOn(documentId),
  };
  return {
    ...service,
    deckApi,
    trackDeckProposalAccept: <
      T extends { documentId: string; contentHash: string; saved: { kind: string } },
    >(
      proposal: { agentName: string; pairingId: string; summary: string } | null | undefined,
      promise: Promise<T>,
    ) => trackDeckProposalAccept(proposal, promise, service.recordDeckActor),
  };
}
