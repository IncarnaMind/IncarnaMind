import type { ScopeKind } from "../../shared/searchScope";
import { silentLogger } from "../activityLog";
import { createAiSdkAnswerEngine } from "../answers";
import { markedSentences } from "../answers/checks/sentences";
import type { PassageSearchPlace, SearchScope, UnreadFile } from "../api";
import { createCheckedFiles } from "../documents/checkedFiles";
import { createEvidence } from "../documents/evidence";
import { InvalidInputError, isRecord } from "../errors";
import { type UnreadPlace, unreadFilesFor } from "../unreadFilesRule";
import type { Stage6 } from "./setupSources";

export function setupScope(ctx: Stage6) {
  const {
    adapters,
    consent,
    db,
    documents,
    folders,
    late,
    parseTurnPlace,
    rerank,
    settings,
    tags,
    timedRerank,
    wall,
  } = ctx;
  const {
    constrainedScope,
    resolveScope,
    folderIdsInScope,
    walledFolderId,
    walledDocument,
    walledDocuments,
    walledFolderName,
    hasWallOutside,
    turnWall,
    walledFolder,
    mayRecheckIn,
    mayRecheckFrom,
    filedWithin,
    mayFileWithin,
    fileWithin,
    scopeDocuments,
    documentsToSearch,
    searchedScope,
  } = wall;
  /** A search's place from input; null when it has none. Only ids cross from the window (#2451). */
  const parsePassagePlace = (input: unknown): PassageSearchPlace | null => {
    if (input === undefined || input === null) return null;
    const invalid = () => new InvalidInputError({ key: "error.search.place" });
    if (!isRecord(input)) throw invalid();
    if (input.kind === "turn") return { kind: "turn", ...parseTurnPlace(input) };
    if (input.kind !== "asked") throw invalid();
    if (typeof input.questionId !== "string" || input.questionId === "") throw invalid();
    return { kind: "asked", questionId: input.questionId };
  };
  // A scope's Folder is a Library Folder, or one of a Linked folder's (the "@" picker offers both).
  const scopeItemName = (kind: ScopeKind, id: string): string | null =>
    kind === "folder"
      ? ([...late.library.folders(), ...folders.list()].find((folder) => folder.id === id)?.name ??
        null)
      : kind === "tag"
        ? (tags.list().find((tag) => tag.id === id)?.name ?? null)
        : (documents.getMany([id])[0]?.name ?? null);
  const unreadFor = (place: UnreadPlace): UnreadFile[] =>
    unreadFilesFor(place, {
      libraryFolders: () => late.library.folders(),
      wallsOf: () => late.library.wallsOf(),
      treeFolderIds: (id) => late.library.treeFolderIds(id),
      treeDocumentIds: (id) => late.library.treeDocumentIds(id),
      allTreeDocumentIds: (id) => late.library.allTreeDocumentIds(id),
      diskFolders: () => folders.list(),
      diskSubtree: (id) => folders.subtree(id),
      documentIds: (filter) => documents.ids(filter),
      documentFolderIdsOf: (ids) => documents.folderIdsOf(ids),
      unreadDocuments: (ids) => documents.unreadFiles(ids),
      unsupportedFiles: () => documents.linkedFolders.unsupportedFiles(),
      scopeDocuments,
      constrainedScope,
      walledFolder,
      walledFolderId,
    });
  const unreadIn = (wanted: SearchScope | null, mindId?: string | null): UnreadFile[] =>
    unreadFor({ kind: "note", mindId: mindId ?? null, scope: wanted });
  // What checks and comparison tables search (#80): as Answers do, without IncarnaMind's own
  // files and the document being checked. Answers themselves search everything, as before.
  const checkedFiles = createCheckedFiles(db, documents.textCopies, (mindId) =>
    late.content.peek(mindId, (blocks) => markedSentences(blocks).length > 0),
  );
  const evidence = createEvidence({
    db,
    textCopies: documents.textCopies,
    checkedFiles,
    documentsCurrent: (stop) => documents.savedAgain.settled(stop),
    textFingerprinted: () => documents.fillTextFingerprints(),
    readImported: (sha256) => {
      const kept = late.wordImports.keptFile(sha256);
      return kept === null ? null : documents.readFileText(kept, "docx");
    },
    log: adapters.log ?? silentLogger,
    leaveOutOwnFiles: () => settings.get().user.leaveOutOwnFiles,
    search: (query, { checkRank, ...options }) =>
      (checkRank ? documents.searchCheckPassages : documents.searchTool)(query, {
        ...options,
        rerank: options.rerank ?? timedRerank(adapters.reranker ?? rerank.active()),
      }),
    best: (query, limit, documentIds) => documents.bestCheckPassages(query, limit, documentIds),
  });
  // Kept so Privacy still lists any earlier web-search consent to revoke.
  consent.registry.register({
    id: "web-search",
    sends: ["web-searches"],
    services: async () => [],
  });
  const answerEngine =
    adapters.answerEngine ?? createAiSdkAnswerEngine({ runEngine: adapters.runEngine });
  return {
    answerEngine,
    checkedFiles,
    constrainedScope,
    documentsToSearch,
    evidence,
    fileWithin,
    filedWithin,
    folderIdsInScope,
    hasWallOutside,
    mayFileWithin,
    mayRecheckFrom,
    mayRecheckIn,
    parsePassagePlace,
    resolveScope,
    scopeDocuments,
    scopeItemName,
    searchedScope,
    turnWall,
    unreadFor,
    unreadIn,
    walledDocument,
    walledDocuments,
    walledFolder,
    walledFolderId,
    walledFolderName,
  };
}

export type Stage7 = Stage6 & ReturnType<typeof setupScope>;
