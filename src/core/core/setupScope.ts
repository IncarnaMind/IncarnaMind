import type { ScopeKind } from "../../shared/searchScope";
import { silentLogger } from "../activityLog";
import { createAiSdkAnswerEngine } from "../answers";
import type { PassageSearchPlace, SearchScope, UnreadFile } from "../api";
import { createEvidence } from "../documents/evidence";
import { InvalidInputError, isRecord } from "../errors";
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
    unsupportedFileWalls,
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
  // A Folder of the Library holds no file that isn't a Document, so it names the folders on disk
  // its Documents are in: a Linked folder filed into it whole names the Linked folder.
  const foldersOnDisk = (folderIds: readonly string[]) => {
    const all = folders.list();
    if (all.length === 0) return [];
    const named = new Set(all.filter((folder) => folderIds.includes(folder.id)).map((f) => f.id));
    const bound = new Set(
      late.library
        .folders()
        .flatMap((folder) =>
          folderIds.includes(folder.id) && folder.boundFolderId ? [folder.boundFolderId] : [],
        ),
    );
    const filed = documents.folderIdsOf(
      folderIds.filter((id) => !named.has(id)).flatMap((id) => late.library.treeDocumentIds(id)),
    );
    return all.filter(
      (folder) => named.has(folder.id) || bound.has(folder.id) || filed.has(folder.id),
    );
  };
  const unreadIn = (wanted: SearchScope | null): UnreadFile[] => {
    const inScope = scopeDocuments(wanted);
    const unread = documents.unreadFiles(inScope ?? undefined);
    // Files in a format not read belong to folders on disk only: a Tag or a Document can't name
    // them. A folder holds those in it and under it, even where no Document is.
    const named = wanted ? foldersOnDisk(wanted.folderIds) : null;
    const scopeWalls = wanted
      ? new Set(
          wanted.folderIds.flatMap((id) => {
            const found = walledFolderId(id);
            return found === null ? [] : [found];
          }),
        )
      : null;
    const unsupported = documents.linkedFolders.unsupportedFiles();
    const wallOfFile = named !== null && unsupported.length > 0 ? unsupportedFileWalls() : null;
    const files = unsupported
      .filter((file) => {
        if (named === null) return true;
        const inFolder = named.some(
          (folder) =>
            folder.linkedFolderId === file.linkedFolderId &&
            (folder.relativePath === "" ||
              file.relativeFolder === folder.relativePath ||
              file.relativeFolder.startsWith(`${folder.relativePath}/`)),
        );
        if (!inFolder) return false;
        const fileWall = wallOfFile?.(file) ?? null;
        return fileWall === null || scopeWalls?.has(fileWall) === true;
      })
      .map(
        (file): UnreadFile => ({
          id: file.path,
          name: file.name,
          reason: "format",
          extension: file.extension,
          documentId: null,
          pages: [],
        }),
      );
    // By name, the same in every interface language: the order they were added in can tie.
    return [...unread, ...files].sort(
      (a, b) => a.name.localeCompare(b.name, "en", { numeric: true }) || a.id.localeCompare(b.id),
    );
  };
  // What checks and comparison tables search (#80): as Answers do, without IncarnaMind's own
  // files and the document being checked. Answers themselves search everything, as before.
  const evidence = createEvidence({
    db,
    textCopies: documents.textCopies,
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
    unreadIn,
    walledDocument,
    walledDocuments,
    walledFolder,
    walledFolderId,
    walledFolderName,
  };
}

export type Stage7 = Stage6 & ReturnType<typeof setupScope>;
