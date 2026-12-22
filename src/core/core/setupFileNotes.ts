import { silentLogger } from "../activityLog";
import { createFileNotes } from "../fileNotes";
import type { Stage34 } from "./setupOwnAiChecks";

export function setupFileNotes(ctx: Stage34) {
  const { adapters, checkItems, checkTargets, content, db, documents, library, minds } = ctx;
  return createFileNotes({
    db,
    content,
    wordImports: ctx.wordImports,
    targetOf: checkItems.useCheckOf,
    peek: checkTargets.peek,
    document: (documentId) => documents.get(documentId),
    filePath: (documentId) => documents.filePath(documentId),
    readAgain: (path) => documents.checkNow(path),
    folderOf: (documentId) => library.folderOfDocument(documentId),
    mind: (mindId) => minds.get(mindId),
    removeMind: ctx.removeMind,
    log: adapters.log ?? silentLogger,
  });
}
