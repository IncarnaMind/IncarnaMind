import { pendingProposals } from "../../shared/proposals";
import type { AgentFiles } from "../agentFiles/index";
import type {
  CheckItem,
  CheckItemState,
  Checkpoint,
  CheckpointList,
  CheckpointReason,
  DeckRestored,
  Document,
  DocumentVersionText,
  MindComparison,
  RenamedCheckpoint,
  RestoredCheckpoint,
} from "../api";
import type { Canvases } from "../canvases";
import type { KeptDecks } from "../decks/kept";
import { isInside } from "../documents/files";
import { InvalidInputError, isRecord } from "../errors";
import type { MindContent } from "../mindContent";
import type { Database } from "../storage";
import { createCanvasVersions } from "./canvasVersions";
import { createDocumentVersions } from "./documentVersions";
import { createHandedVersions } from "./handedVersions";
import { writtenFingerprint } from "./mindQueries";
import { createMindVersions } from "./mindVersions";
import {
  type CheckpointProvenance,
  type DeckActorInput,
  recordDeckActor,
  stampCheckpoint,
} from "./provenance";
import type { ItemVersionList, VersionCheckState, VersionsApi, VersionTarget } from "./types";

export interface VersionsDeps {
  db: Database;
  dataDir: string;
  now(): string;
  newId(): string;
  requireMind(mindId: unknown): string;
  mindUpdatedAt(mindId: string): string;
  content: Pick<MindContent, "storedState" | "peek">;
  checkpoints: {
    list(mindId: string): CheckpointList;
    save(mindId: string, reason: CheckpointReason): Checkpoint;
    rename(mindId: string, checkpointId: string, name: string | null): RenamedCheckpoint;
    compare(input: { mindId: string; from: string; to: string | null }): MindComparison;
    restore(mindId: string, checkpointId: string): RestoredCheckpoint;
  };
  canvases: Canvases;
  handedFiles: AgentFiles;
  keptDecks: KeptDecks;
  document(documentId: string): Document;
  readDeck(documentId: string): Promise<Uint8Array>;
  readFile(path: string): Promise<Uint8Array>;
  writeFile(path: string, bytes: Uint8Array): Promise<void>;
  removeFile?(path: string): Promise<void>;
  readAgain(path: string): Promise<unknown>;
  restoreKeptDeck(input: {
    documentId: string;
    keptId: string;
    shown: string;
  }): Promise<DeckRestored>;
  readVersionText(documentId: string, contentHash: string): DocumentVersionText | null;
  extractDocxText?(bytes: Uint8Array): Promise<DocumentVersionText["pages"]>;
  inHandOverTurn<T>(run: () => Promise<T>): Promise<T>;
  citedCounts(documentId: string): Map<string, number>;
  checkStateForMind?(mindId: string): VersionCheckState | null;
  checkStates?(items: CheckItem[]): CheckItemState[];
  changed(target: VersionTarget): void;
}

function parseTarget(input: unknown): VersionTarget {
  if (!isRecord(input) || typeof input.id !== "string" || input.id === "") {
    throw new InvalidInputError({ key: "error.versions.unknownTarget" });
  }
  if (input.kind === "mind" || input.kind === "canvas" || input.kind === "document") {
    return { kind: input.kind, id: input.id };
  }
  throw new InvalidInputError({ key: "error.versions.unknownTarget" });
}

function parseVersionId(value: unknown): string {
  if (typeof value !== "string" || value === "") {
    throw new InvalidInputError({ key: "error.versions.unknownVersion" });
  }
  return value;
}

/** Unified version listing, read-only viewing, comparison, naming and put-back for every item kind (#4171). */
export function createVersions(deps: VersionsDeps) {
  const canvas = createCanvasVersions({
    db: deps.db,
    canvases: deps.canvases,
    checkStates: deps.checkStates,
    changed: (id) => deps.changed({ kind: "canvas", id }),
  });

  const handed = createHandedVersions({
    db: deps.db,
    dataDir: deps.dataDir,
    now: deps.now,
    handedFiles: deps.handedFiles,
    document: deps.document,
    readKept: deps.readFile,
    writeFile: deps.writeFile,
    removeFile: deps.removeFile,
    readAgain: deps.readAgain,
    readVersionText: deps.readVersionText,
    extractDocxText: deps.extractDocxText,
    inHandOverTurn: deps.inHandOverTurn,
    checkStateForMind: deps.checkStateForMind,
    checkStates: deps.checkStates,
    changed: deps.changed,
  });

  const docs = createDocumentVersions({
    db: deps.db,
    dataDir: deps.dataDir,
    now: deps.now,
    newId: deps.newId,
    document: deps.document,
    keptDecks: deps.keptDecks,
    readDeck: deps.readDeck,
    readFile: deps.readFile,
    restoreKeptDeck: deps.restoreKeptDeck,
    readVersionText: deps.readVersionText,
    citedCounts: deps.citedCounts,
    checkStates: deps.checkStates,
    changed: (id) => deps.changed({ kind: "document", id }),
  });

  const minds = createMindVersions({
    db: deps.db,
    now: deps.now,
    newId: deps.newId,
    requireMind: deps.requireMind,
    mindUpdatedAt: deps.mindUpdatedAt,
    content: deps.content,
    checkpoints: deps.checkpoints,
    handedFiles: deps.handedFiles,
    handed,
    checkStateForMind: deps.checkStateForMind,
    changed: (id) => deps.changed({ kind: "mind", id }),
  });

  // Linked/external PowerPoint decks follow the user-owned `deck_kept` workflow (ADR-0010),
  // while still exposing any non-duplicate hand-over versions from `agent_file_versions`.
  const isLinkedHandedDeck = (doc: Document): boolean =>
    doc.kind === "pptx" && (doc.linkedFolderId !== null || !isInside(deps.dataDir, doc.path));

  const listLinkedHandedDeck = (
    doc: Document,
    handedFile: NonNullable<ReturnType<typeof handed.fileForDocument>>,
  ): ItemVersionList => {
    const kept = deps.keptDecks.of(doc.id);
    const handedVersions = deps.handedFiles.versions(handedFile.id);
    if (kept.length === 0 && handedVersions.at(-1)?.contentHash === doc.contentHash) {
      return handed.listForDocument(doc.id, handedFile);
    }
    const deckList = docs.list(doc);
    const seenHashes = new Set<string>([doc.contentHash, ...kept.map((k) => k.contentHash)]);
    const hashById = new Map(handedVersions.map((ver) => [`v${ver.number}`, ver.contentHash]));
    const extras = handed
      .listForDocument(doc.id, handedFile)
      .versions.filter((ver) => {
        const hash = hashById.get(ver.id);
        return hash !== undefined && !seenHashes.has(hash);
      })
      .map((ver) => ({ ...ver, current: false, canPutBack: false }));
    if (extras.length === 0) return deckList;
    const [currentRow, ...keptRows] = deckList.versions;
    const historical: typeof keptRows = [];
    let keptIndex = 0;
    let handedIndex = 0;
    while (keptIndex < keptRows.length || handedIndex < extras.length) {
      const keptRow = keptRows[keptIndex];
      const handedRow = extras[handedIndex];
      if (keptRow && (!handedRow || keptRow.createdAt >= handedRow.createdAt)) {
        historical.push(keptRow);
        keptIndex++;
      } else if (handedRow) {
        historical.push(handedRow);
        handedIndex++;
      }
    }
    const head =
      currentRow && kept.length === 0 && currentRow.actor.kind === "original"
        ? { ...currentRow, actor: { kind: "user" as const } }
        : currentRow;
    const merged = head ? [head, ...historical] : historical;
    const total = merged.length;
    const oldToNew = new Map<number, number>();
    merged.forEach((ver, index) => {
      if (ver.id.startsWith("kept:") && ver.number !== null)
        oldToNew.set(ver.number, total - index);
    });
    return {
      ...deckList,
      versions: merged.map((ver, index) => ({
        ...ver,
        number: total - index,
        actor:
          ver.actor.kind === "restore" && ver.actor.fromNumber !== null
            ? {
                ...ver.actor,
                fromNumber: oldToNew.get(ver.actor.fromNumber) ?? ver.actor.fromNumber,
              }
            : ver.actor,
      })),
    };
  };

  const api: VersionsApi = {
    async listVersions(rawTarget) {
      const target = parseTarget(rawTarget);
      if (target.kind === "mind") return minds.list(target.id);
      if (target.kind === "canvas") return canvas.list(target.id);
      const doc = deps.document(target.id);
      const handedFile = handed.fileForDocument(doc.id);
      if (!handedFile) return docs.list(doc);
      return isLinkedHandedDeck(doc)
        ? listLinkedHandedDeck(doc, handedFile)
        : handed.listForDocument(doc.id, handedFile);
    },

    async putBackVersion(rawTarget, rawVersionId, options) {
      const target = parseTarget(rawTarget);
      const versionId = parseVersionId(rawVersionId);
      const expectedHash =
        isRecord(options) && typeof options.expectedHash === "string" && options.expectedHash !== ""
          ? options.expectedHash
          : undefined;
      if (target.kind === "mind") return minds.putBack(target.id, versionId);
      if (target.kind === "canvas") return canvas.putBack(target.id, versionId);
      const doc = deps.document(target.id);
      const handedFile = handed.fileForDocument(doc.id);
      return handedFile && !isLinkedHandedDeck(doc)
        ? handed.putBack(target, handedFile, versionId)
        : docs.putBack(doc, versionId, expectedHash);
    },

    async readVersionContent(rawTarget, rawVersionId) {
      const target = parseTarget(rawTarget);
      const versionId = parseVersionId(rawVersionId);
      if (target.kind === "mind") return minds.read(target.id, versionId);
      if (target.kind === "canvas") return canvas.read(target.id, versionId);
      const doc = deps.document(target.id);
      const handedFile = handed.fileForDocument(doc.id);
      return handedFile && (!isLinkedHandedDeck(doc) || /^v\d+$/.test(versionId))
        ? handed.readForDocument(doc.id, handedFile, versionId)
        : docs.read(doc, versionId);
    },

    async compareVersionWithCurrent(rawTarget, rawVersionId) {
      const target = parseTarget(rawTarget);
      const versionId = parseVersionId(rawVersionId);
      if (target.kind === "mind") return minds.compare(target.id, versionId);
      if (target.kind === "canvas") {
        throw new InvalidInputError({ key: "error.versions.noCompare" });
      }
      const doc = deps.document(target.id);
      const handedFile = handed.fileForDocument(doc.id);
      return handedFile && (!isLinkedHandedDeck(doc) || /^v\d+$/.test(versionId))
        ? handed.compareForDocument(doc.id, handedFile, versionId)
        : docs.compare(doc, versionId);
    },

    async renameVersion(rawTarget, rawVersionId, name) {
      const target = parseTarget(rawTarget);
      const versionId = parseVersionId(rawVersionId);
      if (target.kind !== "mind") {
        throw new InvalidInputError({ key: "error.versions.cannotRename" });
      }
      return minds.rename(target.id, versionId, name);
    },
  };

  return {
    api,

    /** Saves a Note checkpoint after an AI/assistant change and stamps its provenance. */
    saveAiCheckpoint(
      mindId: string,
      provenance: CheckpointProvenance,
      snapshot: Uint8Array | null,
      requests: readonly string[],
    ): void {
      try {
        if (deps.checkpoints.list(mindId).current !== null) return;
        if (
          deps.content.peek(mindId, (blocks) =>
            pendingProposals(blocks).some((ref) => requests.includes(ref.request)),
          )
        )
          return;
        if (
          snapshot &&
          writtenFingerprint(snapshot) !== writtenFingerprint(deps.content.storedState(mindId))
        )
          return;
        const saved = deps.checkpoints.save(mindId, "accept");
        stampCheckpoint(deps.db, saved.id, provenance, deps.now());
        deps.changed({ kind: "mind", id: mindId });
      } catch (error) {
        console.error("Failed to record Note version provenance:", error);
      }
    },

    /** Records who made a version of a User's own deck. */
    recordDeckActor(input: DeckActorInput): void {
      try {
        recordDeckActor(deps.db, deps.newId, deps.now, input);
        deps.changed({ kind: "document", id: input.documentId });
      } catch (error) {
        console.error("Failed to record deck version provenance:", error);
      }
    },
  };
}
