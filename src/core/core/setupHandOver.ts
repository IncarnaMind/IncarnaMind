import { readFile } from "node:fs/promises";
import { translate } from "../../shared/i18n";
import { referenceFieldOrder } from "../../shared/references";
import { silentLogger } from "../activityLog";
import { createHandOver } from "../agentFiles/handOver";
import { dropTakenBackCopies } from "../agentFiles/kept";
import { createOwnChanges } from "../agents/ownChanges";
import { fileCheckIdOf } from "../answers/checks/fileChecks";
import { createKeptResults } from "../answers/checks/keptResults";
import { isRead } from "../answers/checks/readAgain";
import { keepsAView } from "../answers/checks/sentences";
import { createKeptDecks } from "../decks/kept";
import { createNodeDeckFiles } from "../decks/places";
import { hashBytes } from "../documents/files";
import { lastReadAt } from "../documents/lastRead";
import { contentWithoutChecks } from "../mindText";
import { inFlow } from "../timing/flows";
import type { Stage27 } from "./setupMeetingOffers";

export function setupHandOver(ctx: Stage27) {
  const {
    adapters,
    aiOutputs,
    annotations,
    boundFolderAt,
    checks,
    content,
    dataDir,
    db,
    documents,
    events,
    fileChecks,
    handedFiles,
    late,
    library,
    lifetime,
    liveDocument,
    minds,
    mindsChanged,
    now,
    platform,
    recentlyDeleted,
    removeMind,
    settings,
    wordImports,
  } = ctx;
  // Outside agents (#351): the User's own agent, paired in Settings, reads its Folders over the
  // socket and gets Citations IncarnaMind minted and checked. Off until the User turns it on.
  const { home } = adapters.paths;
  const agentChanges = createOwnChanges(content, () => crypto.randomUUID());
  // Files outside agents hand over (#3412), each version checked as "Check someone else's file".
  let lastLanguage = settings.get().language;
  const languageNow = () => {
    if (!lifetime.signal.aborted) lastLanguage = settings.get().language;
    return lastLanguage;
  };
  const log = adapters.log ?? silentLogger;
  const runningChecks = () => [
    ...checks.runningChecks(),
    ...late.ownAiChecks.runningChecks(),
    ...(late.acpNarrowChecks?.runningWhole() ?? []),
  ];
  const keepResults = createKeptResults({
    fileChecks,
    checks,
    document: (documentId) => documents.get(documentId),
    lastReadAt: (documentId, contentHash) => lastReadAt(db, documentId, contentHash),
    running: (targetId) => runningChecks().some(({ mindId }) => mindId === targetId),
    needLook: (targetId) =>
      late
        .handedMarks(targetId, null)
        .needLook.filter(({ result }) => result !== "not-checked")
        .map(({ checkId }) => checkId),
    now,
    log,
  });
  events.on("document.status", (document) => {
    if (isRead(document) && fileChecks.find(document.id, document.contentHash))
      void keepResults(document.id, document.contentHash);
  });
  const handOver = createHandOver({
    store: handedFiles,
    dataDir,
    now,
    newId: () => crypto.randomUUID(),
    addHanded: (id, name, file, kind) => {
      const added = documents.addHanded(id, name, file, kind);
      aiOutputs.notify();
      return added;
    },
    readAgain: (path) => documents.checkNow(path),
    placeOf: (path) => documents.placeOf(path),
    filedIn: (documentId) => library.folderOfDocument(documentId),
    filedOnArrival: (path) => boundFolderAt(path),
    document: (documentId) => documents.get(documentId),
    liveDocument: (documentId) => documents.getMany([documentId]).length > 0,
    // What reading the file sets is left out: the Tags automatic tagging gives, the reference fields
    // read from the file. Everything the User sets is in.
    shapeOf: (documentId) => {
      const document = documents.get(documentId);
      const { reference } = document;
      return {
        name: document.name,
        rest: JSON.stringify({
          folderId: library.folderOfDocument(documentId),
          tags: document.tags
            .filter((tag) => tag.source === "user")
            .map((tag) => tag.tagId)
            .sort(),
          notCited: document.notCited,
          readHiddenSheets: document.readHiddenSheets,
          reference: referenceFieldOrder
            .filter((field) => (reference?.sources[field] ?? "file") !== "file")
            .map((field) => [field, reference?.fields[field]]),
          lookedUpAt: reference?.lookedUpAt ?? null,
          // The User can change an annotation's colour and note, not where it is.
          annotations: [...annotations.list(documentId)]
            .sort((a, b) => a.id.localeCompare(b.id))
            .map((each) => [each.id, each.colour, each.note]),
        }),
      };
    },
    contentHashInUse: (hash, except, withExports) =>
      withExports
        ? documents.contentHashInUse(hash, except)
        : documents
            .list()
            .some(
              (document) =>
                document.contentHash === hash &&
                document.id !== except &&
                document.ownFile?.kind !== "export",
            ),
    dropPurged: () => documents.dropPurged(),
    discard: async ({ documentIds, mindIds, copies }) => {
      const at = now();
      // One the User sent to Recently deleted meanwhile is there already, and goes for good too.
      const liveDocuments = documentIds.filter((id) => liveDocument(id) !== undefined);
      if (liveDocuments.length > 0) documents.delete(liveDocuments, at);
      const liveMinds = new Set(minds.list().map((mind) => mind.id));
      const noteMindIds: string[] = [];
      for (const mindId of mindIds) {
        if (fileCheckIdOf(mindId) !== null) fileChecks.discard(mindId);
        else {
          noteMindIds.push(mindId);
          if (liveMinds.has(mindId)) removeMind(mindId, at, false);
        }
      }
      if (noteMindIds.length > 0) await late.clearMindsFiles?.(noteMindIds);
      const refs = [
        ...documentIds.map((id) => ({ kind: "document", id })),
        ...noteMindIds.map((id) => ({ kind: "mind", id })),
      ];
      if (refs.length > 0) recentlyDeleted.deletePermanently(refs);
      // A Word file's check Note keeps the package it was read from, as an imported Note does.
      await Promise.all([wordImports.dropPurged(), documents.dropPurged(copies)]);
    },
    readKept: async (path) => new Uint8Array(await readFile(path)),
    // In the hand-overs' turn: a freed version number's copy and file are written there again.
    startUp: async (keep) => {
      await Promise.all([
        documents.dropPurged().catch((error: unknown) => console.error(error)),
        dropTakenBackCopies({
          db,
          dataDir,
          keep,
          signal: lifetime.signal,
          reportError: (error) => console.error(error),
        }),
      ]);
    },
    signal: lifetime.signal,
    setNotCited: (documentId, notCited) => void documents.setNotCited(documentId, notCited),
    announceDocument: (documentId) => documents.announce(documentId),
    rename: (documentId, name) => void documents.rename(documentId, name),
    assign: (documentId, folderId) => void library.assign(documentId, folderId),
    existingCheck: (documentId, contentHash) =>
      fileChecks.find(documentId, contentHash)?.targetId ?? null,
    makeCheck: async (input) => {
      // With nothing checked as it lands, the version waits on what still stands of the one before.
      if (input.contentHash !== undefined && !settings.get().user.checkAssistantWrites) {
        await keepResults(input.documentId, input.contentHash);
      }
      const made = await inFlow("verify", () => checks.makeCheck(input));
      if (made.ok) fileChecks.used(made.targetId);
      return made;
    },
    checkUnasked: (mindId, options) => inFlow("verify", () => checks.checkUnasked(mindId, options)),
    mindTitle: (mindId) => (fileCheckIdOf(mindId) === null ? minds.get(mindId).title : ""),
    noteAt: (mindId) => {
      // A version's check kept with the file has no name, Folder or words of its own to change.
      if (fileCheckIdOf(mindId) !== null) {
        return fileChecks.ofTarget(mindId)
          ? { title: "", folderId: null, content: "", kept: false }
          : null;
      }
      const note = minds.list().find((each) => each.id === mindId);
      if (!note) return null;
      return {
        title: note.title,
        folderId: note.folderId,
        content: hashBytes(new TextEncoder().encode(content.peek(mindId, contentWithoutChecks))),
        kept: content.peek(mindId, keepsAView),
      };
    },
    nameMind: (mindId, title) => minds.rename(mindId, title),
    notesChanged: () => {
      if (!lifetime.signal.aborted) mindsChanged();
    },
    marks: (mindId, reach) => {
      const {
        needLook,
        supportedIds: _,
        outdated: _outdated,
        ...marks
      } = late.handedMarks(mindId, reach);
      return {
        ...marks,
        left: checks.toJudgeOutside(mindId, true) > 0,
        needLook: needLook.map(({ checkId: __, ...claim }) => claim),
      };
    },
    say: (key, params) => translate(languageNow(), key, params),
    language: languageNow,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    checksWritten: () => settings.get().user.checkAssistantWrites,
    log,
  });
  const keptDecks = createKeptDecks({ db, dataDir, now });
  const documentLive = (documentId: string) =>
    db.get("SELECT 1 AS one FROM documents WHERE id = ? AND purged_at IS NULL", [documentId]) !==
    undefined;
  ctx.startupWork.track(
    keptDecks
      .dropGone(documentLive, Date.now(), lifetime.signal)
      .catch((error: unknown) => console.error("The kept decks couldn't be tidied.", error)),
  );
  // Quitting doesn't wait for it: it looks in the User's folders, which may be out of reach.
  void keptDecks
    .clearUnfinished()
    .catch((error: unknown) => console.error("What a stop left by a deck couldn't go.", error));
  const deckFiles = {
    ...createNodeDeckFiles({
      detectDataless: adapters.linkedFolders?.detectDatalessFiles ?? platform === "darwin",
    }),
    ...adapters.deckFiles,
  };
  const appDeckWrites = new Map<string, Map<string, Set<string>>>();
  const recordAppDeckWrite = (documentId: string, fromHash: string, toHash: string) => {
    if (fromHash === toHash) return;
    let edges = appDeckWrites.get(documentId);
    if (!edges) {
      edges = new Map();
      appDeckWrites.set(documentId, edges);
    }
    let next = edges.get(fromHash);
    if (!next) {
      next = new Set();
      edges.set(fromHash, next);
    }
    next.add(toHash);
    if (edges.size > 64) {
      const oldest = edges.keys().next().value;
      if (oldest !== undefined) edges.delete(oldest);
    }
  };
  const isAppOwnDeckChange = (documentId: string, fromHash: string, toHash: string): boolean => {
    if (fromHash === toHash) return true;
    const edges = appDeckWrites.get(documentId);
    if (!edges) return false;
    const seen = new Set<string>([fromHash]);
    const queue = [fromHash];
    while (queue.length > 0) {
      const current = queue.shift();
      if (current === undefined) break;
      const targets = edges.get(current);
      if (!targets) continue;
      if (targets.has(toHash)) return true;
      for (const next of targets) {
        if (!seen.has(next)) {
          seen.add(next);
          queue.push(next);
        }
      }
    }
    return false;
  };
  return {
    agentChanges,
    deckFiles,
    documentLive,
    handOver,
    home,
    isAppOwnDeckChange,
    keepResults,
    keptDecks,
    recordAppDeckWrite,
  };
}

export type Stage28 = Stage27 & ReturnType<typeof setupHandOver>;
