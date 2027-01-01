import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type * as Y from "yjs";
import { readAppLink } from "../../shared/appLinks";
import { citedLocation } from "../../shared/citations";
import { graphemeBoundary } from "../../shared/graphemes";
import { translate } from "../../shared/i18n";
import type { Translate } from "../../shared/locations";
import { mindName } from "../../shared/naming";
import { paperFor } from "../../shared/printDocument";
import { logActivity, silentLogger } from "../activityLog";
import type { CoreAdapters } from "../adapters";
import { createAgentFiles } from "../agentFiles";
import { createAiOutputs } from "../aiOutputs";
import { checkedVersionOf, createFileChecks } from "../answers/checks/fileChecks";
import { createFileCheckTargets } from "../answers/checks/fileCheckTargets";
import type { AgentOpened, Mind, ProviderError } from "../api";
import { createCanvases } from "../canvases";
import { createConversations, type Turn } from "../conversations";
import { MAX_NAME_LENGTH } from "../documents";
import { MindReadOnlyError } from "../errors";
import { createEventHub } from "../events";
import { systemRegion } from "../language";
import { leavesOut } from "../leftOut";
import { isKnownKind } from "../mindAccess";
import { createMinds } from "../minds";
import { firstLineOf } from "../mindText";
import { createSleepTracker } from "../sleepTracker";
import { type Database, migrate, openDatabase } from "../storage";
import { createTimings } from "../timing/timings";
import { createUnsavedChanges } from "../unsavedChanges";
import type { Stage0 } from "./late";
import { DATABASE_FILE } from "./types";

export function openStorage(adapters: CoreAdapters): Database {
  const { dataDir } = adapters.paths;
  mkdirSync(dataDir, { recursive: true });
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  try {
    adapters.log?.info("core.startup.databaseOpened");
    migrate(db);
    adapters.log?.info("core.startup.storageReady");
  } catch (error) {
    db.close();
    throw error;
  }
  return db;
}

export function setupStorage(ctx: Stage0 & { db: Database }) {
  const { adapters, bind, db, late } = ctx;
  const { dataDir } = adapters.paths;
  const now = () => (adapters.now?.() ?? new Date()).toISOString();
  const timings = createTimings({
    db,
    now: () => adapters.now?.() ?? new Date(),
    log: adapters.log ?? silentLogger,
  });
  timings.prune();
  const systemPaper = () =>
    paperFor(systemRegion(adapters.systemRegion?.(), adapters.systemLanguages()));
  const events = createEventHub();
  const sleep = createSleepTracker({
    onMissedWake: () => (adapters.log ?? silentLogger).warn("sleep.missedWake"),
  });
  const knownSecrets = new Set<string>();
  // Logs what happens from here on, from the events: never the User's content.
  const activity = logActivity(events, adapters.log ?? silentLogger, knownSecrets);
  /** Logs a failed test of a provider's settings, by the kind of error. */
  const loggingTest =
    (what: Parameters<typeof activity.testFailed>[0]) =>
    async <R extends { ok: true } | { ok: false; error: ProviderError }>(
      test: Promise<R>,
    ): Promise<R> => {
      const result = await test;
      if (!result.ok) activity.testFailed(what, result.error.kind);
      return result;
    };
  bind({ fileHasUncheckedText: () => true });
  const aiOutputs = createAiOutputs({
    db,
    now,
    newId: () => crypto.randomUUID(),
    changed: () => {
      if (!late.lifetime.signal.aborted) events.emit("aiOutputs.changed", null);
    },
    hasUncheckedText: (mindId) => late.fileHasUncheckedText(mindId),
  });
  const minds = createMinds(db, now);
  // Pages outside agents publish (#3406), kept with their versions; the host draws them.
  const canvases = createCanvases({
    db,
    ...(adapters.canvasFiles && { files: adapters.canvasFiles }),
    now,
    newId: () => crypto.randomUUID(),
    changed: (list) => {
      events.emit("canvases.changed", list);
      aiOutputs.notify();
    },
    markerWords: (cited) => {
      const t: Translate = (key, params) => translate(late.settings.get().language, key, params);
      const live = new Map(late.documents.names().map((document) => [document.id, document]));
      const labels = new Map(
        cited.map((citation, at) => {
          const document = live.get(citation.documentId);
          const where = citedLocation(citation, t, document ? [document] : null);
          return [
            citation.token,
            t("canvas.cite.label", {
              n: at + 1,
              document: document?.name ?? citation.documentName,
              location: where ?? "",
            }),
          ];
        }),
      );
      return {
        label: (token) => labels.get(token) ?? "",
        notFound: t("canvas.cite.notFound"),
      };
    },
  });
  /** The Mind, if this version may write to it: not one of a kind a newer version made. */
  const writableMind = (mindId: unknown): Mind => {
    const mind = minds.get(mindId);
    if (!isKnownKind(mind.kind)) {
      throw new MindReadOnlyError({ key: "error.mind.newerVersion" });
    }
    return mind;
  };
  const mindExists = (mindId: string) => {
    try {
      minds.get(mindId);
      return true;
    } catch {
      return false;
    }
  };
  /** What an app link names, if it is there now (ADR-0033); null for any other link. */
  const linkedItem = (link: string): AgentOpened["item"] | null => {
    const linked = readAppLink(link);
    if (linked?.kind === "canvas") {
      return canvases.get(linked.id) ? { kind: "canvas", canvasId: linked.id } : null;
    }
    const mindId = linked?.kind === "file" ? newestHandedNote(linked.id) : linked?.id;
    return mindId && (mindExists(mindId) || checkTargets.exists(mindId))
      ? { kind: "mind", mindId }
      : null;
  };
  /** A Mind's name while the User can read it now; null once it is deleted or newer than this version. */
  const readableMindName = (mindId: string): string | null => {
    const found = minds.locate(mindId);
    if (!found || found.deletedAt !== null) return null;
    if (!isKnownKind(minds.get(mindId).kind)) return null;
    return found.name || translate(late.settings.get().language, "mind.untitled");
  };
  const handedFiles = createAgentFiles({ db, now, newId: () => crypto.randomUUID() });
  /** The Note of a handed-over file's newest version that has one; null for none (#3534). */
  const newestHandedNote = (fileId: string): string | null =>
    handedFiles.get(fileId)
      ? (handedFiles
          .versions(fileId)
          .filter((version) => version.mindId !== null)
          .at(-1)?.mindId ?? null)
      : null;
  /**
   * The Notes as the window lists them: the check of an earlier version of a file an outside agent
   * handed over names the Note of its newest version still kept, where it opens (#3412).
   */
  const listedMinds = (): Mind[] => {
    const all = minds.list();
    const live = new Set(all.map((mind) => mind.id));
    const byFile = new Map<string, string[]>();
    for (const { fileId, mindId } of handedFiles.versionNotes()) {
      if (live.has(mindId)) byFile.set(fileId, [...(byFile.get(fileId) ?? []), mindId]);
    }
    const newestOf = new Map<string, string>();
    for (const notes of byFile.values()) {
      const newest = notes.at(-1);
      if (newest) for (const each of notes.slice(0, -1)) newestOf.set(each, newest);
    }
    return all.map((mind) => {
      const newest = newestOf.get(mind.id);
      return newest ? { ...mind, supersededBy: newest } : mind;
    });
  };
  bind({ agentsMindsChanged: () => {}, givenFirstLine: undefined });
  const mindsChanged = () => {
    late.agentsMindsChanged();
    events.emit("minds.changed", listedMinds());
    aiOutputs.notify();
  };
  /**
   * A Note's name for what is read like any Document: an untitled Note's first line that the User
   * didn't leave out of what an AI is given (ADR-0022), "" for none.
   */
  const givenMindName = (mindId: string): string => {
    const found = minds.locate(mindId);
    if (!found || found.titled || found.name === "") return found?.name ?? "";
    const { name } = found;
    const read = (blocks: Y.XmlFragment) =>
      late.givenFirstLine?.(mindId, blocks) ??
      (leavesOut(blocks) ? firstLineOf(blocks, { forAi: true }) : name);
    return found.deletedAt === null
      ? late.content.peek(mindId, read)
      : late.content.peekDeleted(mindId, read);
  };
  function renameJoinedTranscripts(mind: Mind): void {
    const transcripts = late.documents.rows().filter((each) => each.meetingMindId === mind.id);
    if (transcripts.length === 0) return;
    const displayed = givenMindName(mind.id).trim();
    const name = displayed
      ? translate(late.settings.get().language, "meetings.transcript.name", { meeting: displayed })
      : translate(late.settings.get().language, "meetings.transcript.nameAlone");
    events.emit(
      "documents.renamed",
      transcripts.map((document) =>
        late.documents.rename(document.id, name.slice(0, graphemeBoundary(name, MAX_NAME_LENGTH))),
      ),
    );
  }
  // The assistant's conversations (ADR-0017); Answers a quit left being written are settled now.
  const conversations = createConversations(db, now);
  const conversationsChanged = () => events.emit("conversations.changed", null);
  const publishConversation = (turn: Turn) => {
    conversations.publish(turn);
    events.emit("conversation.message", turn.question);
    events.emit("conversation.message", turn.answer);
    conversationsChanged();
  };
  const unsaved = createUnsavedChanges({
    dataDir: adapters.paths.dataDir,
    tempDir: adapters.paths.tempDir ?? tmpdir(),
    changed: (state) => events.emit("minds.unsaved", state),
  });
  bind({ retainCheckEvidence: null });
  const fileChecks = createFileChecks({
    db,
    now,
    newId: () => crypto.randomUUID(),
    changed: (check) =>
      events.emit("checkDoc.changed", { targetId: check.targetId, of: checkedVersionOf(check) }),
  });
  const checkTargets = createFileCheckTargets({
    fileChecks,
    document: (documentId) => late.documents.getMany([documentId])[0] ?? null,
    filePath: (documentId) => late.documents.filePath(documentId),
    noteWordPackage: (mindId) => late.wordImports.packageOf(mindId),
    folderOf: (documentId) => late.library.folderOfDocument(documentId),
    peekNote: (mindId, look) => late.content.peek(mindId, look),
    peekReply: (targetId, look) => late.replyContent.read(targetId, look),
    noteTitle: (mindId) => mindName(minds.get(mindId)),
    canvas: (canvasId) => canvases.get(canvasId),
  });
  bind({ syncMeetingTemplate: undefined });
  return {
    activity,
    aiOutputs,
    canvases,
    checkTargets,
    conversations,
    conversationsChanged,
    dataDir,
    db,
    events,
    fileChecks,
    givenMindName,
    handedFiles,
    knownSecrets,
    linkedItem,
    listedMinds,
    loggingTest,
    mindExists,
    minds,
    mindsChanged,
    newestHandedNote,
    now,
    publishConversation,
    readableMindName,
    renameJoinedTranscripts,
    sleep,
    systemPaper,
    timings,
    unsaved,
    writableMind,
  };
}

export type Stage1 = Stage0 & ReturnType<typeof setupStorage>;
