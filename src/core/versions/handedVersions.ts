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
import { setHandedRestoredFrom } from "./provenance";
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

interface HandedProvRow {
  version_number: number | bigint | null;
  pairing_id: string;
  agent: string;
  pairing_name: string | null;
  pairing_client: string | null;
  conv_id: string | null;
  conv_title: string | null;
  turn_request: string | null;
  conv_first_request: string | null;
}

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

  const restoredFromMap = (fileId: string): Map<string, number> => {
    const rows = db.all<{ id: string; restored_from: number | bigint | null }>(
      `SELECT id, restored_from FROM agent_file_versions
       WHERE file_id = ? AND deleted_at IS NULL AND restored_from IS NOT NULL`,
      [fileId],
    );
    return new Map(rows.map((r) => [r.id, Number(r.restored_from)]));
  };

  const provenanceFor = (fileId: string) => {
    const rows = db.all<HandedProvRow>(
      `SELECT o.version_number, o.pairing_id, o.agent,
              p.name AS pairing_name, p.client AS pairing_client,
              c.id AS conv_id, c.title AS conv_title,
              t.request AS turn_request,
              (SELECT t0.request FROM own_ai_turns t0
               WHERE t0.conversation_id = c.id AND t0.deleted_at IS NULL
               ORDER BY t0.created_at ASC, t0.rowid ASC LIMIT 1) AS conv_first_request
       FROM ai_outputs o
       LEFT JOIN agent_pairings p ON p.id = o.pairing_id
       LEFT JOIN own_ai_conversations c ON c.id = o.conversation_id AND c.deleted_at IS NULL
       LEFT JOIN own_ai_turns t ON t.id = o.turn_id AND t.deleted_at IS NULL
       WHERE o.kind IN ('file', 'word') AND o.target_id = ? AND o.deleted_at IS NULL
       ORDER BY o.updated_at DESC, o.rowid DESC`,
      [fileId],
    );
    const byNumber = new Map<number, HandedProvRow>();
    let fallback: HandedProvRow | null = null;
    for (const row of rows) {
      if (row.version_number !== null) {
        const num = Number(row.version_number);
        if (!byNumber.has(num)) byNumber.set(num, row);
      } else if (fallback === null) {
        fallback = row;
      }
    }
    return { byNumber, fallback };
  };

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
    const restoredMap = restoredFromMap(file.id);
    const { byNumber, fallback } = provenanceFor(file.id);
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
        await deps.writeFile(join(dataDir, relFile), bytes);
        await deps.writeFile(doc.path, bytes);
        let added: ReturnType<AgentFiles["addVersion"]>;
        try {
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
