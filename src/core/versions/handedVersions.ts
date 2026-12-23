import { basename, join } from "node:path";
import { HANDED_FOLDER } from "../agentFiles/handOver";
import type { AgentFiles, StoredHandedFile, StoredHandedVersion } from "../agentFiles/index";
import { wordItemOf } from "../agents/wordFiles";
import type {
  CheckItem,
  CheckItemState,
  Document,
  DocumentVersionText,
  MindComparison,
} from "../api";
import { hashBytes, isInside } from "../documents/files";
import { InvalidInputError, NotFoundError } from "../errors";
import type { Database } from "../storage";
import { checkStateFromItem, cleanRequest, displayAgent } from "./actorHelpers";
import { handedProvenanceFor, handedRestoredFromMap, setHandedRestoredFrom } from "./provenance";
import { comparePlainTextVersions } from "./textCompare";
import type {
  ItemVersion,
  ItemVersionList,
  PutBackVersionResult,
  VersionActor,
  VersionCheckState,
  VersionContent,
  VersionTarget,
} from "./types";

const parseVersionId = (versionId: string): number => {
  const match = /^v(\d+)$/.exec(versionId);
  if (!match) throw new InvalidInputError({ key: "error.versions.unknownVersion" });
  const parsed = Number(match[1]);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new InvalidInputError({ key: "error.versions.unknownVersion" });
  }
  return parsed;
};

export interface HandedVersionsDeps {
  db: Database;
  dataDir: string;
  now(): string;
  handedFiles: AgentFiles;
  document(documentId: string): Document;
  readKept(path: string): Promise<Uint8Array>;
  writeFile(path: string, bytes: Uint8Array): Promise<void>;
  removeFile?(path: string): Promise<void>;
  readAgain(path: string): Promise<unknown>;
  readVersionText(documentId: string, contentHash: string): DocumentVersionText | null;
  extractDocxText?(bytes: Uint8Array): Promise<DocumentVersionText["pages"]>;
  inHandOverTurn<T>(run: () => Promise<T>): Promise<T>;
  checkStateForMind?(mindId: string): VersionCheckState | null;
  checkStates?(items: CheckItem[]): CheckItemState[];
  changed(target: VersionTarget): void;
}

export function createHandedVersions(deps: HandedVersionsDeps) {
  const { db, dataDir, handedFiles } = deps;

  const canWriteOwnCopy = (file: StoredHandedFile): boolean => {
    if (!file.documentId) return false;
    try {
      const doc = deps.document(file.documentId);
      return doc.linkedFolderId === null && isInside(dataDir, doc.path);
    } catch {
      return false;
    }
  };

  const buildList = (
    target: VersionTarget,
    file: StoredHandedFile,
    currentNumber: number,
    compareAllowed: boolean,
  ): ItemVersionList => {
    const forMind = target.kind === "mind";
    const allVersions = handedFiles.versions(file.id);
    const raw = forMind ? allVersions.filter((ver) => ver.mindId !== null) : allVersions;
    const restoredMap = handedRestoredFromMap(db, file.id);
    const { byNumber, fallback } = handedProvenanceFor(db, file.id);
    const writable = forMind || canWriteOwnCopy(file);
    const isWord = wordItemOf(file.path) !== null;
    const ordered = [...raw].reverse();
    const docId = file.documentId;
    const states =
      deps.checkStates && docId
        ? deps.checkStates(
            ordered.map((ver) => ({
              kind: "file" as const,
              documentId: docId,
              contentHash: ver.contentHash,
            })),
          )
        : [];
    const versions: ItemVersion[] = ordered.map((ver, index): ItemVersion => {
      const current = ver.number === currentNumber;
      const restoredFrom = restoredMap.get(ver.id) ?? null;
      const prov = byNumber.get(ver.number) ?? (ver.number === file.version ? fallback : null);
      let actor: VersionActor;
      if (restoredFrom !== null) {
        actor = { kind: "restore", fromNumber: restoredFrom, fromName: null };
      } else if (ver.fromDisk) {
        actor = { kind: "disk", citedCount: 0 };
      } else if (ver.agent === "") {
        actor = { kind: "user" };
      } else {
        actor = {
          kind: "ai",
          agent: displayAgent(
            prov?.pairing_name ?? null,
            prov?.pairing_client ?? null,
            prov?.agent || ver.agent || file.agent,
          ),
          pairingId: prov?.pairing_id ?? file.pairingId,
          conversationId: prov?.conv_id ?? null,
          request: prov
            ? cleanRequest(prov.turn_request, prov.conv_title, prov.conv_first_request)
            : null,
        };
      }
      const check: VersionCheckState | null =
        deps.checkStates && docId
          ? checkStateFromItem(states[index], true)
          : ver.mindId !== null && deps.checkStateForMind
            ? deps.checkStateForMind(ver.mindId)
            : ver.checkedAt === null
              ? { status: "unchecked" }
              : null;
      return {
        id: `v${ver.number}`,
        number: ver.number,
        name: null,
        actor,
        createdAt: ver.createdAt,
        current,
        canPutBack: writable && !current,
        canRename: false,
        canCompare: compareAllowed && !current,
        autosave: false,
        check,
      };
    });
    return {
      target,
      storeKind: isWord ? "word-file" : "handed-file",
      numbered: true,
      readOnlyHistory: !writable,
      versions,
    };
  };

  const versionFor = (file: StoredHandedFile, versionId: string): StoredHandedVersion => {
    const number = parseVersionId(versionId);
    const found = handedFiles.versions(file.id).find((each) => each.number === number);
    if (!found) throw new NotFoundError({ key: "error.handedFile.notFound" });
    return found;
  };

  const pagesForVersion = async (
    documentId: string,
    version: StoredHandedVersion,
  ): Promise<DocumentVersionText["pages"]> => {
    const stored = deps.readVersionText(documentId, version.contentHash);
    if (stored && stored.pages.length > 0) return stored.pages;
    if (deps.extractDocxText) {
      const bytes = await deps.readKept(join(dataDir, version.file));
      return deps.extractDocxText(bytes);
    }
    return [];
  };

  return {
    fileForDocument(documentId: string): StoredHandedFile | null {
      return handedFiles.holding(documentId)[0] ?? null;
    },

    listForDocument(documentId: string, file: StoredHandedFile): ItemVersionList {
      return buildList(
        { kind: "document", id: documentId },
        file,
        file.version,
        file.kind === "docx",
      );
    },

    listForMind(mindId: string, file: StoredHandedFile, currentVersion: number): ItemVersionList {
      return buildList({ kind: "mind", id: mindId }, file, currentVersion, true);
    },

    async readForDocument(
      documentId: string,
      file: StoredHandedFile,
      versionId: string,
    ): Promise<VersionContent> {
      const ver = versionFor(file, versionId);
      const bytes = await deps.readKept(join(dataDir, ver.file));
      return { kind: "file", documentId, fileKind: file.kind, contentHash: ver.contentHash, bytes };
    },

    async compareForDocument(
      documentId: string,
      file: StoredHandedFile,
      versionId: string,
    ): Promise<MindComparison> {
      if (file.kind !== "docx") {
        throw new InvalidInputError({ key: "error.versions.noCompare" });
      }
      const older = versionFor(file, versionId);
      const latest = handedFiles.versions(file.id).at(-1);
      if (!latest) throw new NotFoundError({ key: "error.handedFile.notFound" });
      const [earlierPages, laterPages] = await Promise.all([
        pagesForVersion(documentId, older),
        pagesForVersion(documentId, latest),
      ]);
      return comparePlainTextVersions(earlierPages, laterPages);
    },

    async putBack(
      target: VersionTarget,
      file: StoredHandedFile,
      versionId: string,
    ): Promise<PutBackVersionResult> {
      if (!canWriteOwnCopy(file) || !file.documentId) {
        throw new InvalidInputError({ key: "error.versions.cannotPutBack" });
      }
      const documentId = file.documentId;
      return deps.inHandOverTurn(async () => {
        const liveFile = handedFiles.get(file.id);
        if (!liveFile) throw new NotFoundError({ key: "error.handedFile.notFound" });
        const targetVer = versionFor(liveFile, versionId);
        const beforeNumber = liveFile.version;
        const bytes = await deps.readKept(join(dataDir, targetVer.file));
        const contentHash = hashBytes(bytes);
        const doc = deps.document(documentId);
        const previousBytes = await deps.readKept(doc.path).catch(() => null);
        const nextNumber = beforeNumber + 1;
        const relFile = join(HANDED_FOLDER, liveFile.id, `v${nextNumber}`, basename(doc.path));
        const keptPath = join(dataDir, relFile);
        await deps.writeFile(keptPath, bytes);
        let added: ReturnType<AgentFiles["addVersion"]>;
        try {
          await deps.writeFile(doc.path, bytes);
          added = db.transaction(() => {
            const inserted = handedFiles.addVersion(liveFile.id, {
              contentHash,
              size: bytes.byteLength,
              file: relFile,
              agent: "",
              title: liveFile.title,
            });
            setHandedRestoredFrom(db, inserted.id, targetVer.number, deps.now());
            return inserted;
          });
        } catch (error) {
          if (previousBytes) await deps.writeFile(doc.path, previousBytes).catch(() => undefined);
          await deps.removeFile?.(keptPath).catch(() => undefined);
          throw error;
        }
        await deps.readAgain(doc.path);
        deps.changed({ kind: "document", id: documentId });
        if (target.kind === "mind") deps.changed(target);
        return {
          target,
          beforeVersionId: `v${beforeNumber}`,
          restoredVersionId: `v${targetVer.number}`,
          newNumber: added.number,
        };
      });
    },
  };
}
