import { silentLogger } from "../activityLog";
import { handedCopyAt } from "../agentFiles/handOver";
import {
  addOwnAiReplyCitedUnits,
  addOwnAiReplyCitedVersions,
  eachOwnAiReplyCitation,
} from "../agents/ownAiConversations";
import { createAnnotations } from "../annotations";
import { restateAnnotations } from "../annotations/restate";
import { citeSelection } from "../answers/citations";
import { citedQuotes } from "../answers/citedQuotes";
import {
  addCitedUnits,
  addCitedVersions,
  type CitedUnits,
  type CitedVersions,
  eachCitation,
  isCited,
} from "../answers/citedVersions";
import { reanchorSelections } from "../answers/reanchorSelection";
import { createBackgroundQueue } from "../backgroundQueue";
import { type CitedPages, createCitedPages } from "../citedPages";
import { createDocuments } from "../documents";
import { type OnlineOnlyCheck, statIdentity } from "../documents/files";
import { READING_SPEED } from "../documents/readingSpeed";
import { fsWatchFolder } from "../documents/watcher";
import { createWebPages } from "../documents/web";
import { createPublicFetch } from "../documents/web/fetcher";
import { removeUnfinished } from "../fileNames";
import { documentCitedPages } from "../library/pageImages";
import { createSkills } from "../skills";
import type { Stage3 } from "./setupModels";

export function setupDocuments(ctx: Stage3) {
  const {
    adapters,
    batches,
    bind,
    conversations,
    dataDir,
    db,
    eachCitingMind,
    embedding,
    embeddingModel,
    events,
    folders,
    foldersChanged,
    forgetPasswords,
    handedFiles,
    late,
    lifetime,
    missingFigureRecord,
    now,
    pdfPasswords,
    platform,
    retention,
    settings,
    textRecognitionModel,
    timeIndexing,
    timedRecognition,
  } = ctx;
  // Background work (the watch's checks, saving cited pages): one job at a time, giving way to
  // Answers.
  const background = createBackgroundQueue({ reportError: (error) => console.error(error) });
  const onlineOnly: OnlineOnlyCheck = {
    detectDataless: adapters.linkedFolders?.detectDatalessFiles ?? platform === "darwin",
    isCloudPlaceholder: adapters.linkedFolders?.isCloudPlaceholder,
  };
  let documents: ReturnType<typeof createDocuments>;
  let citedPages: CitedPages;
  let annotations: ReturnType<typeof createAnnotations>;
  /** Set once created, so a failure after it can close it. */
  let createdDocuments: ReturnType<typeof createDocuments> | undefined;
  /** The Transcripts' and the checks', once they are made: they are made after the Documents. */
  bind({
    readsTimedByWriter: (_path: string): boolean => false,
    checkRunning: (): boolean => false,
  });
  try {
    documents = createdDocuments = createDocuments({
      db,
      dataDir,
      ownFolders: () => adapters.paths.ownFolders ?? [],
      now,
      readsTimedByWriter: (path) => late.readsTimedByWriter(path),
      checking: () => late.checkRunning(),
      log: adapters.log ?? silentLogger,
      model: embedding.model,
      textRecognition: textRecognitionModel && timedRecognition(textRecognitionModel),
      ...(adapters.decodePicture && { decodePicture: adapters.decodePicture }),
      ...(adapters.scansAtOnce !== undefined && { scansAtOnce: adapters.scansAtOnce }),
      pdfPassword: (id) => pdfPasswords.of(id),
      readingSpeed: {
        read: () => settings.readDeviceValue(READING_SPEED),
        write: (speed) => db.background(() => settings.writeDeviceValue(READING_SPEED, speed)),
      },
      folders,
      emitStatus: (document, unchanged = false) => {
        timeIndexing(document);
        events.emit("document.status", document);
        // A Document as it was (back from Recently deleted, or embedded again) isn't filed again (#1433, #2023).
        if (!unchanged) late.libraryDocumentChanged(document);
        batches.changed([document.id]);
        late.rebuildMayHaveProgressed();
      },
      emitMoved: (moved) => {
        for (const document of moved) late.fileInBoundFolder(document.id);
        events.emit("documents.moved", moved);
      },
      emitVaultsChanged: (notes) => events.emit("documents.moved", notes),
      emitRemoved: (ids) => {
        events.emit("documents.removed", ids);
        batches.changed(ids);
        forgetPasswords(ids).catch((error: unknown) =>
          console.error("A removed Document's PDF password couldn't be forgotten.", error),
        );
      },
      emitKept: (kept) => events.emit("keptCitationTexts.changed", kept),
      fileAnnotations: (documentId, contentHash, found) => {
        annotations.replaceFileAnnotations(documentId, contentHash, found);
        events.emit("annotations.changed", { documentId });
      },
      foldersChanged,
      linkedFoldersChanged: (list) => {
        events.emit("linkedFolders.changed", list);
        batches.linkedFoldersChanged(list);
      },
      onFound: (documentId) => {
        batches.found(documentId);
        // One back with a folder linked again has the filing it had: windows hear of it here (#5129).
        if (!late.fileInBoundFolder(documentId)) late.library.moved([documentId]);
      },
      onNotCitedChoice: (documentId, at) => handedFiles.settleNotCited(documentId, at),
      handedCopyAt: (path) =>
        handedCopyAt(
          handedFiles,
          path,
          (documentId) => documents.getMany([documentId])[0]?.linkedFolderId === null,
        ),
      // There is something to search now: the built-in reranking model downloads, if it reranks.
      onReady: () => late.prepareRerank(),
      onRebuildProgress: () => late.rebuildMayHaveProgressed(),
      // Citations live in Minds, anywhere: in Answers, or copied into Notes; and in
      // conversations. Features other than Citations retain what they need too.
      citedUnits: (documentIds) => {
        const wanted = new Set(documentIds);
        const cited: CitedUnits[] = [];
        eachCitingMind((fragment) => addCitedUnits(fragment, wanted, cited));
        conversations.addCitedUnits(wanted, cited);
        addOwnAiReplyCitedUnits(db, wanted, cited, adapters.log);
        retention.addRetainedUnits(wanted, cited);
        return cited;
      },
      citedQuotes: (documentId) => citedQuotes(db, documentId),
      quotesRestated: (version, pages, restated) => {
        if (restateAnnotations(db, version, pages, restated, now()))
          events.emit("annotations.changed", { documentId: version.documentId });
      },
      // iCloud Drive before macOS 14 downloads a stub's file when asked by its command-line tool.
      ...(platform === "darwin" && {
        downloadStub: async (path: string) => {
          const child = await adapters.processes.spawn("brctl", ["download", path]);
          await new Promise<void>((resolve) => {
            child.once("exit", () => resolve());
            child.once("error", () => resolve());
          });
        },
      }),
      linkedFolders: {
        ...onlineOnly,
        watch:
          adapters.linkedFolders?.watch ??
          fsWatchFolder(adapters.linkedFolders?.settleMs ?? 300, { onlineOnly }),
        stat: adapters.linkedFolders?.stat ?? statIdentity,
        retryMs: adapters.linkedFolders?.retryMs ?? 30_000,
      },
    });
    citedPages = createCitedPages({
      db,
      dataDir,
      now,
      retention,
      background,
      document: (id) => documents.getMany([id])[0] ?? null,
      filePath: (id) => documents.filePath(id, true),
      openings: documents.openings,
      drawPdf: async (documentId, file, contentHash, pages, signal) =>
        documentCitedPages(file, contentHash, pages, signal, await pdfPasswords.of(documentId)),
      capturePage: adapters.capturePage,
      onSaved: (saved) => events.emit("citedPage.saved", saved),
      onFileHeld: (path) => documents.checkFile(path),
      log: adapters.log ?? silentLogger,
    });
    // Old versions' text, the text kept of unlinked Documents, and the cited pages, that no
    // Citation quotes and no feature retains any more go, at startup only: nothing is being
    // written or undone then, so no Citation is in flight. The retained versions are one
    // query, whatever their kind, and one walk over the Minds serves both.
    const collectVersions = documents.hasOldVersions() || documents.keptCitationTexts().length > 0;
    const pagesCited = citedPages.collector();
    if (collectVersions || pagesCited) {
      const cited: CitedVersions = new Map();
      let complete = true;
      eachCitingMind((fragment, mindId) => {
        if (collectVersions) {
          try {
            if (!addCitedVersions(fragment, cited)) {
              complete = false;
              missingFigureRecord(mindId, "keeping old versions");
            }
          } catch (error) {
            complete = false;
            console.error(`Mind ${mindId}: reading retained source dependencies failed`, error);
          }
        }
        if (pagesCited) eachCitation(fragment, pagesCited.cite);
      });
      // First, so a version only a page that went retained goes now too.
      if (pagesCited) {
        conversations.eachCitation(pagesCited.cite);
        eachOwnAiReplyCitation(db, pagesCited.cite, adapters.log);
        pagesCited.collect();
      }
      if (collectVersions && complete) {
        conversations.addCitedVersions(cited);
        addOwnAiReplyCitedVersions(db, cited, adapters.log);
        retention.addRetainedVersions(cited);
        const quoted = (documentId: string, contentHash: string) =>
          isCited(cited, documentId, contentHash);
        documents.collectOldVersions(quoted);
        documents.releaseKeptText(quoted);
      }
    }
    citedPages.sweep();
    retention.forgetReleased();
    citedPages.forgetGone();
  } catch (error) {
    lifetime.abort();
    // Created, but collecting old versions failed.
    createdDocuments?.close();
    embeddingModel.close();
    db.close();
    throw error;
  }
  bind({ documents });
  annotations = createAnnotations(db, now, {
    currentVersion: (documentId) => documents.currentVersion(documentId),
    cite: (documentId, anchor) =>
      citeSelection(documents, {
        documentId,
        parts: anchor.parts,
        ...(anchor.area && { area: anchor.area }),
        unit: anchor.unit ?? null,
        ...(anchor.around && { around: anchor.around }),
      }),
    reanchor: (documentId, contentHash, items) =>
      reanchorSelections(documents, documentId, contentHash, items),
  });
  const annotationsChanged = (documentId: string) =>
    events.emit("annotations.changed", { documentId });
  // A saved page and its pictures are fetched only from the public internet: never this
  // computer or a local network, every redirect checked as an address is (#2553).
  const publicFetcher = createPublicFetch(adapters.web);
  const webPages = createWebPages({
    db,
    dataDir,
    now,
    documents,
    languages: () =>
      settings.get().language === "zh-CN" ? ["zh-CN", "zh;q=0.9", "en;q=0.8"] : ["en", "*;q=0.5"],
    fetch: publicFetcher.fetch,
    pictureFetch: publicFetcher.fetch,
    ...(adapters.pageLook ? { look: adapters.pageLook } : {}),
    keepLookByDefault: () => settings.get().user.keepWebPageLook,
    localOnly: () => embedding.localOnly(),
    signal: lifetime.signal,
    reportError: (error) => console.error("A web page's picture or look couldn't be kept:", error),
    ...adapters.webPages,
  });
  ctx.startupWork.track(removeUnfinished(dataDir));
  ctx.startupWork.track(webPages.dropPurged().catch((error: unknown) => console.error(error)));
  // A Citation was made, in an Answer (in a Mind or a conversation) or with a suggestion the
  // User accepted: its page is saved in the background.
  events.on("answer.finished", (finished) => citedPages.citationsMade(finished.citations));
  events.on("suggestion.accepted", (accepted) => citedPages.citationsMade([accepted.citation]));
  events.on("document.status", ({ id }) => citedPages.documentChanged(id));
  documents.openings.restAll();
  citedPages.start();
  let skills: ReturnType<typeof createSkills>;
  try {
    skills = createSkills({
      db,
      dataDir,
      now,
      reportError: (error) => console.error(error),
      builtInSkills: adapters.paths.builtInSkills,
    });
  } catch (error) {
    lifetime.abort();
    documents.close();
    embeddingModel.close();
    db.close();
    throw error;
  }
  /** Skills changed: say so; whether scripts can run, and so what chat sends, may have too. */
  const skillsChanged = () => {
    events.emit("skills.changed", skills.list());
  };
  return {
    annotations,
    annotationsChanged,
    background,
    citedPages,
    documents,
    publicFetcher,
    skills,
    skillsChanged,
    webPages,
  };
}

export type Stage4 = Stage3 & ReturnType<typeof setupDocuments>;
