import { readFile, realpath, rm } from "node:fs/promises";
import { basename, dirname } from "node:path";
import { translate } from "../../shared/i18n";
import { silentLogger } from "../activityLog";
import { createHandedOnDisk } from "../agentFiles/onDisk";
import { createVersionRead } from "../agentFiles/versionRead";
import { createCheckedFileNow } from "../answers/checks/checkedFileNow";
import { isInside } from "../documents/files";
import { writeWholeFile } from "../documents/writeWhole";
import type { Stage31 } from "./setupAgents";

/** A conversation's folder is named by its key; one a move kept beside it goes on after the key. */
const CONVERSATION_FOLDER = /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(?: \(moved|$)/;

const foldersAbove = (path: string): string[] => {
  const above = dirname(path);
  return above === path ? [] : [above, ...foldersAbove(above)];
};

export function setupHandedOnDisk(ctx: Stage31) {
  const {
    adapters,
    agents,
    bind,
    dataDir,
    deckFiles,
    documents,
    events,
    fileChecks,
    handOver,
    handedFiles,
    late,
    lifetime,
    now,
    settings,
    walledFolderName,
  } = ctx;
  const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
  const inConversationFolder = async (path: string): Promise<boolean> => {
    for (const folder of foldersAbove(path)) {
      const key = CONVERSATION_FOLDER.exec(basename(folder))?.[1];
      const kept = key === undefined ? null : await adapters.ownAi?.folder?.(key);
      if (kept && dirname(kept) === dirname(folder)) return true;
    }
    return false;
  };
  const document = (documentId: string) => documents.get(documentId);
  const handedOnDisk = createHandedOnDisk({
    store: handedFiles,
    dataDir,
    files: adapters.canvasFiles ?? null,
    onlineOnly: (path) => deckFiles.isCloudPlaceholder(path),
    inOurFolder: async (path) =>
      isInside(dataDir, path) ||
      isInside(await realpath(dataDir), path) ||
      (await inConversationFolder(path)),
    document,
    liveDocument: (documentId) => documents.getMany([documentId]).length > 0,
    placeOf: (path) => documents.placeOf(path),
    walledOff: (file, documentId) =>
      walledFolderName(documentId) !== null &&
      agents.reads(file.pairingId, { folderIds: [], documentIds: [documentId] }).documentIds
        .length === 0,
    contentHashInUse: (contentHash, except) => documents.contentHashInUse(contentHash, except),
    readKept: async (path) => new Uint8Array(await readFile(path)),
    writeWhole: writeWholeFile,
    removeCopy: (folder) => rm(folder, { recursive: true, force: true }),
    readAgain: (path) => documents.checkNow(path),
    versionRead: createVersionRead({
      document,
      now,
      sleep,
      signal: lifetime.signal,
      say: (key) => translate(settings.get().language, key),
    }),
    inHandOverTurn: (run) => handOver.inTurn(run),
    checking: (documentId) =>
      late.checkItems.checkStates([{ kind: "file", documentId }])[0]?.kind === "checking",
    versionsChanged: (documentId) => {
      if (!lifetime.signal.aborted)
        events.emit("versions.changed", { target: { kind: "document", id: documentId } });
    },
    sleep,
    signal: lifetime.signal,
    log: adapters.log ?? silentLogger,
  });
  const checkedFileNow = createCheckedFileNow({
    fileChecks,
    document,
    isLive: (documentId) => documents.getMany([documentId]).length > 0,
    handed: (documentId) => (handedFiles.holding(documentId).length > 0 ? handedOnDisk : null),
    savedAgain: documents.savedAgain,
    searched: (mindId, allDocuments) => late.checks.searchedDocuments(mindId, allDocuments),
    say: (key, values) => translate(settings.get().language, key, values),
    sleep,
    signal: lifetime.signal,
  });
  bind({ checkedFileNow });
  return { checkedFileNow, handedOnDisk };
}

export type StageOnDisk = Stage31 & ReturnType<typeof setupHandedOnDisk>;
