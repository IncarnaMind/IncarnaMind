import { mkdirSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { silentLogger } from "../activityLog";
import { createDeckCorrections } from "../decks/corrections";
import {
  copyBeside,
  type DeckPlaceDeps,
  deckPlaceFor,
  isKeptDeck,
  keptVersion,
  ownFile,
} from "../decks/places";
import { createDeckProposalStore } from "../decks/proposalStore";
import { createDeckProposals } from "../decks/proposals";
import { createDeckSittings } from "../decks/sittings";
import { hashBytes } from "../documents/files";
import { InvalidInputError, TranslatableError } from "../errors";
import { wireCoreVersions } from "../versions/wire";
import type { Stage28 } from "./setupHandOver";

export function setupDeckProposals(ctx: Stage28) {
  const {
    adapters,
    canvases,
    checkpoints,
    content,
    dataDir,
    db,
    deckFiles,
    documents,
    events,
    handOver,
    handedFiles,
    isAppOwnDeckChange,
    keptDecks,
    late,
    library,
    lifetime,
    minds,
    now,
    outputs,
    platform,
    recordAppDeckWrite,
    writableMind,
  } = ctx;
  const deckPlaces: DeckPlaceDeps = {
    dataDir,
    document: (documentId) => documents.get(documentId),
    pathOf: (documentId) => documents.pathEvenDeleted(documentId),
    readAgain: (path) => documents.checkNow(path),
    documentAt: (path) => documents.placeOf(path).documentId,
    addFile: async (path, folderId) => {
      const added = await late.addDocuments([path], folderId === null ? {} : { groupId: folderId });
      const [document] = added.documents;
      if (!document) throw new Error(`The Library skipped it: ${added.skipped[0]?.reason}.`);
      return document.id;
    },
    folderOf: (documentId) => library.folderOfDocument(documentId),
    inLinkedFolder: (path) => documents.placeOf(path).linkedFolderId !== null,
    save: (file) => outputs.save(file),
    handed: handedFiles,
    kept: keptDecks,
    inHandOverTurn: (run) => handOver.inTurn(run),
    onWritten: recordAppDeckWrite,
    files: deckFiles,
    platform,
    now,
    newId: () => crypto.randomUUID(),
  };
  const readDeck = async (documentId: string, shown?: string, shownBytes?: Uint8Array) => {
    const path = documents.pathEvenDeleted(documentId);
    const info = await deckFiles.stat(path).catch(() => null);
    const cloud = await deckFiles.isCloudPlaceholder(path, info);
    if (!cloud && info !== null) {
      try {
        // Through `documents.filePath` so `library.check` records an external save even without a watcher.
        const currentPath = await documents.filePath(documentId);
        return await deckFiles.readFile(currentPath);
      } catch {
        // File vanished, became unavailable, or was exclusively locked between stat and read: fall back below.
      }
    }
    if (
      shownBytes &&
      shown &&
      hashBytes(shownBytes) === shown &&
      documents.get(documentId).contentHash === shown
    ) {
      return shownBytes;
    }
    if (cloud) {
      throw new TranslatableError({
        key: "error.deck.unwritable.cloud",
        values: { name: basename(path) },
      });
    }
    return await deckFiles.readFile(await documents.filePath(documentId));
  };
  const deckCorrections = createDeckCorrections();
  const deckSittings = createDeckSittings({
    corrections: deckCorrections,
    read: readDeck,
    placeFor: (documentId, bytes) => deckPlaceFor(deckPlaces, documentId, bytes),
    copyBeside: async (documentId, bytes, unasked) => {
      const copy = await copyBeside(deckPlaces, documentId, bytes, unasked);
      return {
        documentId: copy.documentId,
        saved: {
          kind: "copy",
          name: copy.file.name,
          path: copy.file.path,
          inDefaultFolder: copy.file.inDefaultFolder,
          beside: copy.beside,
        },
        place: copy.place,
      };
    },
    newId: () => crypto.randomUUID(),
    nameOf: (documentId) => basename(documents.pathEvenDeleted(documentId)),
    folderNameOf: (documentId) => basename(dirname(documents.pathEvenDeleted(documentId))),
  });
  const deckUndoDir = join(dataDir, "deck-proposal-undos");
  const deckUndoLog = adapters.log ?? silentLogger;
  const logDeckUndoError = (event: string, error: unknown) => {
    deckUndoLog.error(event, {
      folder: basename(deckUndoDir),
      error: error instanceof Error ? error.name : "unknown",
      message: error instanceof Error ? error.message : String(error),
    });
  };
  // Proposal Undo snapshots don't survive restart; clear any leftover directory from an earlier run.
  const deckUndoCleared = rm(deckUndoDir, { recursive: true, force: true }).catch(
    (error: unknown) => {
      logDeckUndoError("deck.proposalUndo.clearFailed", error);
    },
  );
  const deckUndoPath = (undoId: string): string => {
    if (!/^[0-9a-f-]+$/i.test(undoId)) {
      throw new InvalidInputError({ key: "error.deck.proposalUndoMissing" });
    }
    return join(deckUndoDir, `${undoId}.pptx`);
  };
  const writeDeckTarget = async (
    place: ReturnType<typeof deckPlaceFor>,
    documentId: string,
    nextBytes: Uint8Array,
  ) => {
    const written = await place.write(nextBytes);
    if (written.kind === "changed") {
      throw new TranslatableError({ key: "error.deck.changed" });
    }
    if (written.kind === "unwritable") {
      throw new TranslatableError({
        key: `error.deck.unwritable.${written.why}`,
        values: { name: written.name, folder: written.folder ?? "" },
      });
    }
    deckSittings.endOn(documentId);
    return { documentId: written.documentId, saved: written.saved };
  };
  const deckProposals = createDeckProposals({
    store: createDeckProposalStore(db),
    onStoreError: (event, error) => {
      deckUndoLog.error(event, { error: error instanceof Error ? error.name : "unknown" });
    },
    corrections: deckCorrections,
    read: (documentId) => readDeck(documentId),
    inDocumentTurn: (documentId, run) => deckSittings.inDocumentTurn(documentId, run),
    isAppOwnChange: isAppOwnDeckChange,
    hasWaitingEdit: (documentId) => deckSittings.hasWaiting(documentId),
    writeDeck: (documentId, baseBytes, nextBytes, { keepOriginal }) =>
      writeDeckTarget(
        keepOriginal
          ? deckPlaceFor(deckPlaces, documentId, baseBytes)
          : isKeptDeck(deckPlaces, documentId)
            ? keptVersion(deckPlaces, documentId, baseBytes)
            : ownFile(deckPlaces, documentId, baseBytes, { kept: true, sitting: false }),
        documentId,
        nextBytes,
      ),
    undoStore: {
      put: async (undoId, bytes) => {
        await deckUndoCleared;
        mkdirSync(deckUndoDir, { recursive: true });
        await writeFile(deckUndoPath(undoId), bytes);
      },
      get: async (undoId) => {
        try {
          return new Uint8Array(await readFile(deckUndoPath(undoId)));
        } catch (error: unknown) {
          logDeckUndoError("deck.proposalUndo.readFailed", error);
          return null;
        }
      },
      del: async (undoId) => {
        await rm(deckUndoPath(undoId), { force: true }).catch((error: unknown) => {
          logDeckUndoError("deck.proposalUndo.deleteFailed", error);
        });
      },
    },
    onChanged: (documentId, proposals) => {
      events.emit("deck.proposals", { documentId, proposals });
    },
    newId: () => crypto.randomUUID(),
    now,
  });
  /** Hand edits of decks being written now: the host waits for them before it quits. */
  const decksBeingWritten = new Set<Promise<unknown>>();
  const writingDeck = <T>(writing: Promise<T>): Promise<T> => {
    decksBeingWritten.add(writing);
    const done = () => decksBeingWritten.delete(writing);
    writing.then(done, done);
    return writing;
  };
  const versions = wireCoreVersions({
    db,
    dataDir,
    now,
    writableMind,
    minds,
    documents,
    content,
    checkpoints,
    canvases,
    handedFiles,
    keptDecks,
    deckPlaces,
    deckSittings,
    handOver,
    readDeck,
    writingDeck,
    checkStates: (items) => late.checkItems.checkStates(items),
    emitChanged: (target) =>
      !lifetime.signal.aborted && events.emit("versions.changed", { target }),
  });
  return { deckProposals, deckUndoLog, decksBeingWritten, readDeck, versions, writingDeck };
}

export type Stage29 = Stage28 & ReturnType<typeof setupDeckProposals>;
