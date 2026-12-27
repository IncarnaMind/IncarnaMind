import { createNoteQuoteGate } from "../agents/noteQuoteGate";
import type { Stage33 } from "./setupMeetingBriefs";

export function setupNoteRequestGate(ctx: Stage33) {
  const {
    agents,
    checkTargets,
    documents,
    hasWallOutside,
    library,
    mayRecheckIn,
    minds,
    settings,
    walledFolderName,
  } = ctx;
  return createNoteQuoteGate({
    liveDocuments: () => documents.names(),
    readableDocumentIds: (pairingId, mindId, documentIds) =>
      agents.reads(pairingId, { folderIds: [], documentIds }, mindId).documentIds,
    mayRecheckIn,
    walledFolderName,
    hasWallOutside,
    hasUnreadableWall: (pairingId, mindId) => {
      if (!hasWallOutside(mindId)) return false;
      const walls = library.folders().filter((folder) => folder.keepInside);
      const own = minds.list().find((mind) => mind.id === mindId)?.folderId;
      const ownWall = own ? library.wallOf(own) : null;
      const allowed = new Set(
        agents.reads(
          pairingId,
          { folderIds: walls.map((folder) => folder.id), documentIds: [] },
          mindId,
        ).folderIds,
      );
      return walls.some((folder) => folder.id !== ownWall && !allowed.has(folder.id));
    },
    language: () => settings.get().language,
    peekMind: checkTargets.peek,
  });
}
