import { canvasHostOf } from "../../shared/canvases";
import { recheckCitation } from "../answers/citations";
import { createCanvasExports } from "../canvases/export";
import { protectionOf } from "../decks/protection";
import { openPackage } from "../documents/formats/zip";
import { NotFoundError } from "../errors";
import type { Stage36 } from "./setupFinalWiring";
import type { Core } from "./types";

export function apiDecksCanvases(
  ctx: Stage36,
): Pick<
  Core,
  | "closingFiles"
  | "markFilesUnfinished"
  | "writingDecks"
  | "deckRefusal"
  | "deckProposals"
  | "deckProposalPreview"
  | "acceptDeckProposal"
  | "rejectDeckProposal"
  | "undoDeckProposal"
  | "handedFileOf"
  | "listCanvases"
  | "showCanvas"
  | "listCanvasVersions"
  | "restoreCanvasVersion"
  | "canvasCitation"
  | "deleteCanvas"
  | "saveCanvasHtmlExport"
  | "canvasShowing"
  | "canvasShowingFrame"
  | "saveCanvasExportFile"
  | "serveCanvas"
  | "writeCanvasStorage"
  | "listAgentRequests"
  | "listAiOutputs"
  | "readAiOutputNoteSnapshot"
> &
  Stage36["versions"]["deckApi"] &
  Stage36["versions"]["api"] {
  const {
    agents,
    aiOutputs,
    canvases,
    deckProposals,
    decksBeingWritten,
    documents,
    filesClosing,
    handedFiles,
    library,
    outputs,
    readDeck,
    removeCanvas,
    settings,
    versions,
    walledDocument,
    walledFolderId,
    walledFolderName,
    writingDeck,
  } = ctx;
  const canvasExports = createCanvasExports({
    canvases,
    outputs,
    language: () => settings.get().language,
    documents: () => documents.names(),
    walledFolderId,
    walledDocument,
    walledFolderName,
    hasWallOutsideFolder: (folderId) => {
      const ownWall = walledFolderId(folderId);
      return library.folders().some((folder) => folder.keepInside && folder.id !== ownWall);
    },
  });
  return {
    ...versions.deckApi,
    closingFiles: () => filesClosing.closingFiles(),
    markFilesUnfinished: () => filesClosing.markUnfinished(),
    writingDecks: () =>
      decksBeingWritten.size === 0
        ? null
        : Promise.allSettled([...decksBeingWritten]).then(() => undefined),
    deckRefusal: async (documentId) => {
      if (typeof documentId !== "string") return null;
      const zip = openPackage(await readDeck(documentId));
      return zip.rewritable ? protectionOf(zip) : "unrewritable";
    },
    deckProposals: async (documentId) => deckProposals.list(documentId),
    deckProposalPreview: (proposalId, options) =>
      deckProposals.previewBytes(proposalId, options?.fit),
    acceptDeckProposal: (proposalId, options) =>
      writingDeck(
        versions.trackDeckProposalAccept(
          deckProposals.get(proposalId),
          deckProposals.accept(proposalId, options),
        ),
      ),
    rejectDeckProposal: async (proposalId) => deckProposals.reject(proposalId),
    undoDeckProposal: (undoId) => writingDeck(deckProposals.undo(undoId)),
    handedFileOf: async (mindId) => {
      const found = handedFiles.ofMind(mindId);
      if (!found) return null;
      const { pairingId: _, path: __, ...file } = found.file;
      return {
        file,
        version: found.version.number,
        versions: handedFiles
          .versions(found.file.id)
          .map(
            ({
              id: _id,
              file: _file,
              unread: _unread,
              checkedAt: _checked,
              fromDisk: _fromDisk,
              ...version
            }) => version,
          ),
      };
    },
    listCanvases: async () => canvases.forWindows(),
    showCanvas: async (canvasId, version) =>
      canvases.show(
        typeof canvasId === "string" ? canvasId : "",
        Number.isInteger(version) ? version : undefined,
      ),
    listCanvasVersions: async (canvasId) =>
      canvases.versions(typeof canvasId === "string" ? canvasId : ""),
    restoreCanvasVersion: async (canvasId, version) => {
      if (!Number.isInteger(version))
        throw new NotFoundError({ key: "error.canvas.versionNotFound" });
      const { pairingId: _, ...canvas } = canvases.restoreVersion(
        typeof canvasId === "string" ? canvasId : "",
        version,
      );
      return canvas;
    },
    canvasCitation: async (frameUrl, token) => {
      const host = typeof frameUrl === "string" ? canvasHostOf(frameUrl) : null;
      const found = host && typeof token === "string" ? canvases.citation(host, token) : null;
      if (!found) return null;
      const { citation, number } = found;
      const now = recheckCitation(documents, {
        documentId: citation.documentId,
        quote: citation.quote,
        pageFrom: citation.pageFrom,
        pageTo: citation.pageTo,
        location: citation.location,
        contentHash: citation.contentHash,
      });
      return {
        documentId: citation.documentId,
        quote: citation.quote,
        pageFrom: citation.pageFrom,
        pageTo: citation.pageTo,
        location: citation.location,
        contentHash: citation.contentHash,
        check: now.check,
        checkReason: now.checkReason,
        number,
      };
    },
    deleteCanvas: async (canvasId) => removeCanvas(canvasId),
    saveCanvasHtmlExport: (canvasId, version) =>
      canvasExports.saveHtml(
        typeof canvasId === "string" ? canvasId : "",
        Number.isInteger(version) ? version : undefined,
      ),
    canvasShowing: (host) => canvases.showing(host),
    canvasShowingFrame: (host) => canvases.showingFrame(host),
    saveCanvasExportFile: (canvasId, format, data, options) =>
      canvasExports.saveFile(canvasId, format, data, options),
    serveCanvas: (host, path) => canvases.served(host, path),
    writeCanvasStorage: (host, delta) => canvases.writeStorage(host, delta),
    listAgentRequests: async (mindId) =>
      typeof mindId === "string" ? agents.requestsFor(mindId) : [],
    listAiOutputs: async () => aiOutputs.list(),
    readAiOutputNoteSnapshot: async (versionId) => aiOutputs.readNoteSnapshot(versionId),
    ...versions.api,
  };
}
