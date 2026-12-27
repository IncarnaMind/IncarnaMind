import { join } from "node:path";
import { fileCheckIdOf } from "../answers/checks/fileChecks";
import { addCitedUnits, type CitedUnits } from "../answers/citedVersions";
import type { AnswerSearchOptions } from "../answers/engine";
import type { TurnPlace } from "../api";
import { readQuestionPlace } from "../conversations/questionPlace";
import { createOwnFiles } from "../documents/ownFiles";
import type { Reranker } from "../documents/searchTool";
import { tunedSearch } from "../documents/searchTuning";
import { InvalidInputError, isRecord } from "../errors";
import { KeyCharacterError, storedApiKey } from "../providers/apiKey";
import { BUILT_IN_RERANKING_MODEL } from "../reranking";
import { createSources, FIND_SOURCES_SENDS } from "../sources";
import { createAddressPdfs } from "../sources/addressPdfs";
import { createSourceHttp, SourceError } from "../sources/http";
import { createSourceProviders, sourceKeySecret } from "../sources/providers";
import { createWorkWall } from "../workWall";
import type { Stage5 } from "./setupProviders";

export function setupSources(ctx: Stage5) {
  const {
    adapters,
    batches,
    checkTargets,
    consent,
    content,
    conversations,
    dataDir,
    db,
    documents,
    embedding,
    folders,
    late,
    lifetime,
    mindExists,
    minds,
    now,
    pace,
    paceTimers,
    readableMindName,
    rerank,
    secrets,
    timings,
    webPages,
  } = ctx;
  // Find sources (#296): searches Source providers with consent, never in local mode, and adds
  // what the User chooses to the Library, as Documents (open copies) or reference records.
  const folder = join(dataDir, "Sources");
  const addFile = async (
    path: string,
    folderId: string | null,
    added: (documentId: string) => void,
  ) => {
    const batchId = batches.begin(folderId);
    try {
      const result = await documents.add([path], (documentId) => {
        batches.added(batchId, documentId);
        added(documentId);
      });
      return result.documents[0] ?? null;
    } finally {
      batches.done(batchId);
    }
  };
  const addressPdfs = createAddressPdfs({
    db,
    now,
    folder,
    addFile,
    document: (id) => documents.get(id),
  });
  const sources = createSources({
    db,
    now,
    clock: () => paceTimers.now(),
    consent,
    localOnly: () => embedding.localOnly(),
    secrets,
    providers: createSourceProviders(adapters.sourceProviders, async (id) => {
      try {
        return storedApiKey(await secrets.tryGet(sourceKeySecret(id)));
      } catch (error) {
        if (error instanceof KeyCharacterError)
          throw new SourceError("key-rejected", error.message);
        throw error;
      }
    }),
    http: createSourceHttp(pace, paceTimers),
    folder,
    checkFolder: (folderId) => {
      late.library.target({ groupId: folderId });
    },
    addFile,
    async savePage(address, folderId, added) {
      // A found source's copy is the text the User asked for, not how its page looks.
      let made = false;
      const result = await webPages.save(
        { address, keepLook: false },
        (documentId) => {
          made = true;
          added(documentId);
        },
        undefined,
        "user",
        undefined,
        folderId === null ? undefined : (documentId) => late.library.assign(documentId, folderId),
      );
      if (result.outcome === "failed") return null;
      if (!result.existing && !made && folderId !== null) {
        late.library.assign(result.document.id, folderId);
      }
      return { document: documents.get(result.document.id), existing: result.existing };
    },
    document: (id) => documents.get(id),
    signal: lifetime.signal,
    reportError: (error) => console.error(error),
  });
  // A provider is asked only once the User searches it, as Look up's services are: the Privacy
  // page lists each one the User has decided on, to revoke.
  consent.registry.register({
    id: "find-sources",
    sends: FIND_SOURCES_SENDS,
    sendsTo: (serviceId) => sources.sendsTo(serviceId),
    services: async () => [],
  });
  ctx.startupWork.track(sources.dropPurged().catch((error: unknown) => console.error(error)));
  /** The User's Documents searched as an Answer searches them: the search Tool, reranked as the User chose unless `rerank` is false. */
  const timedRerank = (reranker: Reranker | undefined): Reranker | undefined =>
    reranker &&
    ((query, candidates, signal, background) =>
      timings.local(
        "rerank",
        rerank.usesBuiltIn() ? BUILT_IN_RERANKING_MODEL.name : "rerank service",
        () => reranker(query, candidates, signal, background),
        () => candidates.length,
      ));
  const searchDocuments = (
    query: string,
    documentIds: readonly string[] | null,
    signal?: AbortSignal,
    { rerank: reranking = true, parameters, background }: AnswerSearchOptions = {},
  ) => {
    const options = {
      signal,
      rerank: reranking ? timedRerank(adapters.reranker ?? rerank.active()) : undefined,
      documentIds: documentIds ?? undefined,
      ...(parameters && { parameters }),
      ...(background === true && { background }),
    };
    const tuning = adapters.answerSearch;
    return tuning
      ? tunedSearch(tuning, query, options, (tuned) => documents.searchTool(query, tuned))
      : documents.searchTool(query, options);
  };
  // The fingerprints of the files IncarnaMind writes (#80).
  const ownFiles = createOwnFiles(db, now);
  const folderOfNote = (mindId: string | null): string | null => {
    if (mindId === null) return null;
    // A file's check reads from the file's own Folder (#4170).
    if (fileCheckIdOf(mindId) !== null) return checkTargets.folderOf(mindId);
    return mindExists(mindId) ? minds.get(mindId).folderId : null;
  };
  /** A Note and a conversation as the API takes them: an id or null each, neither left out. */
  const parseTurnPlace = (input: unknown): TurnPlace => {
    const idOf = (value: unknown) => {
      if (value === null) return null;
      if (typeof value === "string" && value !== "") return value;
      throw new InvalidInputError({ key: "error.turnPlace" });
    };
    const place = isRecord(input) ? input : {};
    return { mindId: idOf(place.mindId), conversationId: idOf(place.conversationId) };
  };
  /**
   * "Every Document" for a search with no Search scope: the examples' until the User has a
   * Document of their own, and from then on theirs and the examples `mindId` cites (#1942, #3083).
   * Null: all of them, as an example's own Note always searches. `focusOnly`: `mindId` is only the
   * Note in focus of a Question asked in the assistant, so an example's is not the User's work and
   * adds none of the examples (#3487).
   */
  const unscopedDocuments = (mindId: string | null, focusOnly = false): string[] | null => {
    const made = late.examples.made();
    const exampleNote = mindId !== null && made.mindIds.includes(mindId);
    if (made.documentIds.length === 0) return null;
    const left = new Set(made.documentIds);
    // The examples are the User's Library until a Document of their own exists (#1942), a
    // meeting's Transcript among them: a first meeting's Note searches its own words only.
    const own = documents.ids({}).filter((id) => !left.has(id));
    // An example Note searches the User's own Documents and its own example's Documents, never
    // another example's (#3819), so lending that one example keeps Check within reach.
    if (exampleNote && !focusOnly) {
      return [...new Set([...own, ...(late.examples.documentsOf(mindId) ?? [])])];
    }
    if (own.length === 0) return null;
    if (mindId === null || exampleNote || fileCheckIdOf(mindId) !== null) return own;
    // A Note the User wrote against an example is their own work, so what it cites stays in its
    // reach, for its checks, Answers and assistant alike (#3083).
    const cited: CitedUnits[] = [];
    content.peek(mindId, (blocks) => addCitedUnits(blocks, left, cited));
    return [...new Set([...own, ...cited.map((each) => each.documentId)])];
  };
  const wall = createWorkWall({
    library: () => late.library,
    documents,
    linkedFolders: folders,
    ownFiles,
    wallVersion: () => {
      const writes = db.get<{ value: number }>("SELECT total_changes() AS value")?.value;
      const other = db.get<{ data_version: number }>("PRAGMA data_version")?.data_version;
      return `${writes}:${other}`;
    },
    folderOfNote,
    folderOfTurn: ({ mindId, conversationId }) => {
      if (mindId !== null) return minds.get(mindId).folderId;
      return conversationId === null ? null : conversations.get(conversationId).folderId;
    },
    unscopedDocuments,
    readableNote: (mindId) => readableMindName(mindId) !== null,
    askedQuestion: (questionId) => readQuestionPlace(db, questionId),
  });
  return {
    addressPdfs,
    folderOfNote,
    ownFiles,
    parseTurnPlace,
    searchDocuments,
    sources,
    timedRerank,
    unscopedDocuments,
    wall,
  };
}

export type Stage6 = Stage5 & ReturnType<typeof setupSources>;
