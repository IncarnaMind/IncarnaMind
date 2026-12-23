import type * as Y from "yjs";
import { mindName } from "../../shared/naming";
import { cleanStagedProposals } from "../../shared/proposals";
import { silentLogger } from "../activityLog";
import { createAiUse } from "../aiUse";
import { fileCheckIdOf } from "../answers/checks/fileChecks";
import type { Document, RecordAiUseInput } from "../api";
import { createCitedIn } from "../citedIn";
import { createConsent } from "../consent";
import { createPdfPasswords } from "../documents/pdfPasswords";
import { createViewing } from "../documents/viewing";
import { NotFoundError } from "../errors";
import { turnOnAtFirstStart } from "../firstStart";
import { createFolders } from "../folders";
import { createBatches } from "../library/batches";
import { keyMarks } from "../markKeys";
import { createMindContent } from "../mindContent";
import { createMindIndex } from "../mindIndex";
import { createMindSnapshots } from "../mindSnapshots";
import { firstLineOf } from "../mindText";
import { createNoteConversations } from "../noteConversations";
import { createChanges } from "../proposals/apply";
import { createReframedResults } from "../reframedResults";
import { createSecrets } from "../secrets";
import { createSettings } from "../settings";
import { createTags } from "../tags";
import { ensureWorkspace } from "../workspace";
import { accountName } from "./helpers";
import type { Stage1 } from "./setupStorage";

export function setupContent(ctx: Stage1) {
  const {
    adapters,
    bind,
    db,
    events,
    knownSecrets,
    late,
    minds,
    mindsChanged,
    now,
    renameJoinedTranscripts,
    unsaved,
  } = ctx;
  const content = createMindContent(
    db,
    now,
    (mindId, update, cause, upgrade) => {
      events.emit("mind.update", { mindId, update, ...(cause && { cause }) });
      // Only notes the change; what became of AI text is worked out once the Mind is quiet.
      aiUse.contentStored(mindId);
      if (!upgrade) late.checkpoints.edited(mindId);
      mindIndex.contentStored(mindId);
      noteConversations.changed(mindId);
      late.syncMeetingTemplate?.(mindId);
      const renamed = minds.setAutoTitle(mindId, content.peek(mindId, firstLineOf));
      if (renamed) {
        const mind = minds.get(mindId);
        if (!mind.title) renameJoinedTranscripts(mind);
      }
      if ((!upgrade && minds.markEdited(mindId)) || renamed) mindsChanged();
    },
    {
      unsaved: unsaved.mindUnsaved,
      persisted: (mindId) => {
        late.rebuildFigureRetention(mindId);
        late.retainCheckEvidence?.(mindId);
      },
      compacted: (mindId, keys) => {
        try {
          reframed.compacted(mindId, keys);
        } catch (error) {
          // Runs inside the compaction's transaction: a Note is worked out again rather than fail it.
          console.error(
            `Mind ${mindId}: keeping its results' frames through compaction failed`,
            error,
          );
        }
      },
      upgraded: (mindId, before, after) => late.checkpoints.redrawn(mindId, before, after),
      upgrade: (blocks) => {
        const keyed = keyMarks(blocks);
        const cleaned = cleanStagedProposals(blocks);
        return keyed || cleaned;
      },
    },
  );
  bind({ content });
  const mindSnapshots = createMindSnapshots(content);
  const reframed = createReframedResults({
    db,
    now,
    build: adapters.build,
    content,
    title: (mindId) => {
      try {
        return mindName(minds.get(mindId));
      } catch (error) {
        if (error instanceof NotFoundError) return null;
        throw error;
      }
    },
    known: (mindId) => events.emit("mind.reframed", { mindId }),
    reportError: (error) => console.error(error),
  });
  const noteConversations = createNoteConversations({
    content,
    mindIds: () => minds.list().map((mind) => mind.id),
  });
  const changes = createChanges({ notes: content, now: () => adapters.now?.() ?? new Date() });
  // A Mind waiting in Recently deleted comes back with its Citations, so it counts until it is purged.
  const eachCitingMind = (
    visit: (blocks: Y.XmlFragment, mindId: string) => void,
    exceptMindId?: string,
  ) => {
    for (const mind of db.all<{ id: string; deleted_at: string | null }>(
      "SELECT id, deleted_at FROM minds WHERE purged_at IS NULL",
    )) {
      if (mind.id === exceptMindId) continue;
      const look = (blocks: Y.XmlFragment) => visit(blocks, mind.id);
      if (mind.deleted_at === null) content.peek(mind.id, look);
      else content.peekDeleted(mind.id, look);
    }
  };
  bind({ noteReadAgain: undefined });
  const citedIn = createCitedIn(db, content, (notes) =>
    events.emit("citations.changed", { notes }),
  );
  const mindIndex = createMindIndex({
    db,
    now,
    content,
    readAgain: (mindId) => {
      try {
        late.noteReadAgain?.(mindId);
      } finally {
        reframed.keep(mindId);
        citedIn.read(mindId);
      }
    },
    reportError: (error) => console.error(error),
  });
  // The record of AI use stays on this computer: it takes nothing from the network or the usage-data catalog.
  const aiUse = createAiUse({
    db,
    now,
    content,
    requireMind: (mindId) => {
      if (fileCheckIdOf(mindId) === null) minds.get(mindId);
    },
    changed: (status) => events.emit("aiUse.changed", status),
    reportError: (error) => console.error(error),
  });
  const recordAllAiUse = (inputs: readonly RecordAiUseInput[]) => {
    aiUse.recordAll(inputs);
  };
  // A writing suggestion the User accepted (#282). It holds no Block ids: the words went into
  // the paragraph being written, so there is nothing to follow, only the use to record.
  events.on("suggestion.accepted", (accepted) => {
    aiUse.record([
      {
        mindId: accepted.mindId,
        kind: "suggestion-accepted",
        providerId: accepted.providerId,
        modelId: accepted.modelId,
        characters: accepted.characters,
        occurredAt: accepted.acceptedAt,
      },
    ]);
  });
  // The level Skill scripts run at: the given Executor's, else the local one's below ("none").
  const scriptSandbox = adapters.executor?.level ?? "none";
  const capture = adapters.audioCapture;
  const settings = createSettings(
    db,
    now,
    adapters.systemLanguages,
    scriptSandbox,
    !capture ? "none" : capture.systemAudio ? "both" : "microphone",
    () => adapters.systemUserName?.() || accountName(),
    adapters.sandboxProblem ?? null,
    adapters.transcriber !== undefined,
  );
  bind({ settings });
  try {
    if (ensureWorkspace(db, now).made) {
      turnOnAtFirstStart({
        settings,
        loginItem: adapters.loginItem,
        callWatcher: adapters.callWatcher,
        records: capture !== undefined,
        log: adapters.log ?? silentLogger,
      });
    }
  } catch (error) {
    db.close();
    throw error;
  }
  const folders = createFolders(db, now);
  const foldersChanged = () => events.emit("folders.changed", folders.list());
  const tags = createTags(db, now, () => settings.get().language);
  const tagsChanged = () => {
    events.emit("tags.changed", tags.list());
  };
  /** Set once rerank exists: a Document became ready, so the built-in reranking model is needed. */
  bind({ prepareRerank: () => {} });
  bind({ libraryDocumentChanged: (_document: Document) => {} });
  const batches = createBatches({
    db,
    emit: (batch) => events.emit("documents.batch", batch),
    file: (documentId, groupId) => late.library.file(documentId, groupId),
  });
  const rememberSecret = (secret: string) => {
    knownSecrets.add(secret);
  };
  const secrets = createSecrets(adapters.keychain, settings, rememberSecret);
  const pdfPasswords = createPdfPasswords(secrets, settings);
  const viewing = createViewing();
  /** Forgets the passwords of Documents gone from the Library (#763), and says which are kept. */
  const forgetPasswords = async (ids: readonly string[]) => {
    const kept = pdfPasswords.kept();
    const gone = ids.filter((id) => kept.includes(id));
    if (gone.length === 0) return;
    for (const id of gone) await pdfPasswords.forget(id);
    events.emit("documentPasswords.changed", pdfPasswords.kept());
  };
  const consent = createConsent(db, events, now);
  return {
    aiUse,
    batches,
    changes,
    citedIn,
    consent,
    content,
    eachCitingMind,
    folders,
    foldersChanged,
    forgetPasswords,
    mindIndex,
    mindSnapshots,
    noteConversations,
    pdfPasswords,
    recordAllAiUse,
    reframed,
    rememberSecret,
    secrets,
    settings,
    tags,
    tagsChanged,
    viewing,
  };
}

export type Stage2 = Stage1 & ReturnType<typeof setupContent>;
