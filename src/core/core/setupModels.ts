import type * as Y from "yjs";
import { decisionsOn, proposalRequestOf } from "../../shared/proposals";
import { silentLogger } from "../activityLog";
import { createFilesClosing, createFilesWork } from "../agents/conversationFilesWork";
import { addCitedUnit, type CitedUnits, figureCitations } from "../answers/citedVersions";
import {
  CONTENT_SCHEMA_VERSION,
  type Document,
  type EmbeddingModelStatus,
  MIND_CONTENT_FIELD,
  MIND_PROPOSAL_REQUESTS_FIELD,
} from "../api";
import { createCheckpoints } from "../checkpoints";
import {
  createVersionRetention,
  NOTE_FIGURE_CHECKPOINT_PREFIX,
  noteFigureCheckpointOwner,
} from "../documents/retention";
import {
  BUILT_IN_TEXT_RECOGNITION_MODEL,
  createTextRecognitionModel,
  type TextRecognitionModel,
} from "../documents/scan";
import { BUILT_IN_EMBEDDING_MODEL, createEmbeddingModel } from "../embedding";
import { createActiveEmbedding } from "../embedding/active";
import { createModelSources, MODEL_COPIES } from "../embedding/modelSources";
import { contentVersionOf, hasPendingMindChanges } from "../mindContent";
import { createModelRuntimeFolderNotice } from "../modelRuntimeFolder";
import { createModelSpend } from "../modelSpend";
import { createOutsideAiUsageTracker } from "../ownAiUsage";
import { createPrivacy } from "../privacy";
import { createAiSdkEmbeddingModel } from "../providers/embeddings";
import { createUsageData } from "../usageData";
import { aiProgramOf } from "../usageEvents";
import { STILL_PROCESSING } from "./helpers";
import type { Stage2 } from "./setupContent";

export function setupModels(ctx: Stage2) {
  const {
    adapters,
    bind,
    consent,
    content,
    dataDir,
    db,
    events,
    late,
    now,
    secrets,
    settings,
    timings,
    writableMind,
  } = ctx;
  /** Aborts work still running (model downloads, a ChatGPT sign-in, provider requests) when the core closes. */
  const lifetime = new AbortController();
  bind({ lifetime });
  const filesClosing = createFilesClosing(adapters.conversationFilesStore);
  const closingWork = createFilesWork();
  const startupWork = createFilesWork();
  const downloads = adapters.modelDownloads;
  const modelCopies = downloads?.copies ?? MODEL_COPIES;
  const modelSources = createModelSources({
    fetch: downloads?.fetch ?? fetch,
    now: () => (adapters.now?.() ?? new Date()).getTime(),
    language: () => settings.get().language,
    choice: () => settings.get().device.modelSource,
    ...(downloads?.proxy && { proxy: downloads.proxy }),
    copies: modelCopies,
    ...(downloads?.stallMs !== undefined && { stallMs: downloads.stallMs }),
    log: adapters.log ?? silentLogger,
  });
  const embeddingModel = createEmbeddingModel({
    definition: BUILT_IN_EMBEDDING_MODEL,
    source: adapters.embeddingModelSource,
    sources: modelSources,
    dataDir,
    embedder: adapters.embedder,
    emitStatus: (status) => events.emit("embeddingModel.status", status),
  });
  // Reads scanned pages (#397), when this copy has a recognizer to read them with.
  const textRecognitionModel = adapters.textRecognizer
    ? createTextRecognitionModel({
        definition: BUILT_IN_TEXT_RECOGNITION_MODEL,
        source: adapters.textRecognitionModelSource,
        sources: modelSources,
        dataDir,
        recognizer: adapters.textRecognizer,
        emitStatus: (status) => events.emit("textRecognitionModel.status", status),
      })
    : undefined;
  // A Document waiting for its password counts as indexing until it is read.
  const indexingSince = new Map<string, number>();
  const timeIndexing = (document: Document) => {
    const since = indexingSince.get(document.id);
    if (document.status === "extracting") {
      if (since === undefined) indexingSince.set(document.id, performance.now());
      return;
    }
    if (since === undefined || STILL_PROCESSING.has(document.status)) return;
    indexingSince.delete(document.id);
    if (document.status !== "ready") return;
    timings.step("index-document", document.kind, performance.now() - since, document.pageCount);
  };
  const timedRecognition = (model: TextRecognitionModel): TextRecognitionModel => ({
    get reader() {
      return model.reader;
    },
    status: () => model.status(),
    retry: () => model.retry(),
    onReady: (listener) => model.onReady(listener),
    read: (picture, page, quietly) =>
      timings.local(
        "ocr-page",
        model.reader,
        () => model.read(picture, page, quietly),
        (lines) => lines.length,
      ),
    readFile: (file, page, quietly) =>
      timings.local("ocr-page", model.reader, () => model.readFile(file, page, quietly)),
    close: () => model.close(),
  });
  /** What `getTextRecognitionModel` says in a copy that has no recognizer: nothing to download. */
  const textRecognitionUnavailable: EmbeddingModelStatus = {
    name: BUILT_IN_TEXT_RECOGNITION_MODEL.name,
    host: new URL(BUILT_IN_TEXT_RECOGNITION_MODEL.source.baseUrl).host,
    state: "not-downloaded",
    downloadedBytes: 0,
    totalBytes: 0,
    error: null,
  };
  /** Reports the embedding settings again; set once Documents exist. */
  bind({ embeddingChanged: () => {} });
  /** A Document's status changed: during a rebuild, its progress may have too. */
  bind({ rebuildMayHaveProgressed: () => {} });
  // The embedding model search uses: the built-in one, or the provider the User chose.
  const embedding = createActiveEmbedding({
    builtIn: embeddingModel,
    settings,
    secrets,
    consent,
    createModel: adapters.createEmbeddingModel ?? createAiSdkEmbeddingModel,
    signal: lifetime.signal,
    onChange: () => late.embeddingChanged(),
    onDataFlowsChange: () => {
      void late.dataFlowsChanged().catch((error: unknown) => {
        if (!lifetime.signal.aborted) console.error(error);
      });
    },
    accountKey: async (kind) => (await late.chat.apiKeyOf(kind))?.apiKey ?? null,
  });
  const onUsageDisabled: (() => void)[] = [];
  // Usage data: only from a copy built to send it, only while the User agrees, never in local mode.
  const usageData = createUsageData({
    settings,
    sender: adapters.usageData,
    localOnly: () => embedding.localOnly(),
    onDisabled: () => {
      for (const drop of onUsageDisabled) drop();
    },
  });
  const recordAiConnected = (client: string | null) => {
    usageData.record({
      event: "ai_connected",
      fields: { program: aiProgramOf(client) },
    });
  };
  const outsideUsage = createOutsideAiUsageTracker({
    enabled: () => usageData.isSending(),
    record: (event) => usageData.record(event),
    now: () => (adapters.now?.() ?? new Date()).getTime(),
  });
  const countedFixAskRequests = new Set<string>();
  const recordFixAskLanded = (requestId: string) => {
    if (!usageData.isSending() || countedFixAskRequests.has(requestId)) return;
    countedFixAskRequests.add(requestId);
    usageData.record({ event: "check_fix_applied", fields: { way: "asked_ai" } });
  };
  const acceptedFixAskRequests = (doc: Y.Doc): Set<string> => {
    const found = new Set<string>();
    const map = doc.getMap(MIND_PROPOSAL_REQUESTS_FIELD);
    for (const requestId of map.keys()) {
      const made = proposalRequestOf(doc, requestId);
      if (made?.source === "outside-agent" && made.fixAsk === true) {
        if (decisionsOn(doc, requestId).accepted > 0) found.add(requestId);
      }
    }
    return found;
  };
  onUsageDisabled.push(() => {
    outsideUsage.clear();
    countedFixAskRequests.clear();
  });
  const modelSpend = createModelSpend({
    db,
    settings,
    now: () => adapters.now?.() ?? new Date(),
    sending: () => usageData.status().enabled,
    record: (event) => usageData.record(event),
  });
  const privacy = createPrivacy({ settings, crashReporter: adapters.crashReporter, usageData });
  const privacyChanged = () => events.emit("privacy.changed", privacy.status());
  const modelRuntimeFolder = createModelRuntimeFolderNotice(
    db,
    adapters.modelRuntimeFolder,
    adapters.shell,
    adapters.log,
  );
  const platform = process.platform;
  const retention = createVersionRetention(db, now);
  const missingFigureRecords = new Set<string>();
  /** Once a Mind, however often its changes are stored: the log isn't the place the User sees it. */
  const missingFigureRecord = (mindId: string, keeping: string) => {
    if (missingFigureRecords.has(mindId)) return;
    missingFigureRecords.add(mindId);
    console.error(`Mind ${mindId}: a calculated figure's Analysis record is missing; ${keeping}`);
  };
  const rebuildFigureRetention = (mindId: string) => {
    if (
      content.isLoaded(mindId) &&
      content.read(mindId, (blocks) => blocks.doc !== null && hasPendingMindChanges(blocks.doc))
    )
      return;
    content.readPersisted(mindId, (doc) => {
      if (contentVersionOf(doc) > CONTENT_SCHEMA_VERSION || hasPendingMindChanges(doc)) return;
      let citations: ReturnType<typeof figureCitations>;
      try {
        citations = figureCitations(doc.getXmlFragment(MIND_CONTENT_FIELD));
      } catch (error) {
        console.error(`Mind ${mindId}: retaining calculated figure sources failed`, error);
        return;
      }
      // A figure whose Analysis record is gone doesn't say what it rests on: keep what is retained.
      if (citations === null) {
        missingFigureRecord(mindId, "keeping its retained sources");
        return;
      }
      const documents = new Set(
        citations.flatMap(({ documentId }) => (typeof documentId === "string" ? [documentId] : [])),
      );
      const units: CitedUnits[] = [];
      for (const citation of citations) addCitedUnit(citation, documents, units);
      const versions = units.flatMap(({ documentId, contentHash, pageFrom, pageTo }) =>
        contentHash ? [{ documentId, contentHash, pageFrom, pageTo }] : [],
      );
      db.transaction(() => {
        retention.retain("note-figure", mindId, versions);
        retention.retain("checkpoint", noteFigureCheckpointOwner(mindId), versions);
      });
    });
  };
  bind({ rebuildFigureRetention });
  for (const { id } of db.all<{ id: string }>(
    `SELECT m.id FROM minds m WHERE m.purged_at IS NOT NULL AND EXISTS (
       SELECT 1 FROM retained_versions r WHERE r.deleted_at IS NULL AND
         ((r.kind = 'note-figure' AND r.owner_id = m.id)
          OR (r.kind = 'checkpoint' AND r.owner_id = ? || m.id)))`,
    [NOTE_FIGURE_CHECKPOINT_PREFIX],
  ))
    rebuildFigureRetention(id);
  const checkpoints = createCheckpoints({
    db,
    now,
    content,
    retention,
    rebuildFigureRetention,
    requireMind: (mindId) => writableMind(mindId).id,
    changed: (mindId) => {
      events.emit("checkpoints.changed", { mindId });
      events.emit("versions.changed", { target: { kind: "mind", id: mindId } });
    },
    settleAnswers: (mindId) => {
      late.answers.settleOrphans(mindId);
      late.checks.settleStale(mindId);
    },
    reportError: (error) => console.error(error),
    log: adapters.log ?? silentLogger,
    personId: () => settings.get().user.personId ?? null,
  });
  bind({ checkpoints });
  return {
    acceptedFixAskRequests,
    checkpoints,
    embedding,
    embeddingModel,
    closingWork,
    filesClosing,
    lifetime,
    startupWork,
    missingFigureRecord,
    modelCopies,
    modelRuntimeFolder,
    modelSources,
    modelSpend,
    onUsageDisabled,
    outsideUsage,
    platform,
    privacy,
    privacyChanged,
    rebuildFigureRetention,
    recordAiConnected,
    recordFixAskLanded,
    retention,
    textRecognitionModel,
    textRecognitionUnavailable,
    timeIndexing,
    timedRecognition,
    usageData,
  };
}

export type Stage3 = Stage2 & ReturnType<typeof setupModels>;
