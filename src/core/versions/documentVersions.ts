import type { Document, DocumentVersionText, MindComparison } from "../api";
import { InvalidInputError, NotFoundError } from "../errors";
import { checkStateFromItem } from "./actorHelpers";
import { createDeckVersions, type DeckVersionsDeps } from "./deckVersions";
import { comparePlainTextVersions } from "./textCompare";
import type { ItemVersion, ItemVersionList, PutBackVersionResult, VersionContent } from "./types";

interface StoredDocVersionRow {
  content_hash: string;
  version_at: string;
}

interface WebPageRow {
  content_hash: string;
  fetched_at: string;
  has_text: number;
}

const TEXT_COMPARE_KINDS = new Set<Document["kind"]>([
  "docx",
  "markdown",
  "text",
  "rtf",
  "html",
  "web",
]);

export interface DocumentVersionsDeps extends DeckVersionsDeps {
  document(documentId: string): Document;
  readVersionText(documentId: string, contentHash: string): DocumentVersionText | null;
  citedCounts(documentId: string): Map<string, number>;
}

export function createDocumentVersions(deps: DocumentVersionsDeps) {
  const { db } = deps;
  const decks = createDeckVersions(deps);

  const listWeb = (doc: Document): ItemVersionList => {
    const rows = db.all<WebPageRow>(
      `SELECT w.content_hash, w.fetched_at,
              EXISTS (
                SELECT 1 FROM document_pages dp JOIN documents d ON d.id = dp.document_id
                WHERE dp.document_id = w.document_id AND dp.content_hash = w.content_hash
                  AND dp.deleted_at IS NULL AND d.processing_version != 0
              ) AS has_text
       FROM web_pages w
       WHERE w.document_id = ? AND w.deleted_at IS NULL
       ORDER BY w.fetched_at DESC, w.rowid DESC`,
      [doc.id],
    );
    const counts = rows.length > 1 ? deps.citedCounts(doc.id) : new Map<string, number>();
    const keptRows = rows.filter(
      (row) => row.content_hash === doc.contentHash || row.has_text === 1,
    );
    const oldestIndex = keptRows.length - 1;
    const states = deps.checkStates
      ? deps.checkStates(
          keptRows.map((row) => ({
            kind: "file" as const,
            documentId: doc.id,
            contentHash: row.content_hash,
          })),
        )
      : [];
    const versions: ItemVersion[] = keptRows.map((row, index) => {
      const current = row.content_hash === doc.contentHash;
      return {
        id: `hash:${row.content_hash}`,
        number: null,
        name: null,
        actor: {
          kind: "web",
          fetchedAgain: index < oldestIndex,
          citedCount: counts.get(row.content_hash) ?? 0,
        },
        createdAt: row.fetched_at,
        current,
        canPutBack: false,
        canRename: false,
        canCompare: !current && row.has_text === 1,
        autosave: false,
        check: deps.checkStates ? checkStateFromItem(states[index], false) : null,
      };
    });
    return {
      target: { kind: "document", id: doc.id },
      storeKind: "web",
      numbered: false,
      readOnlyHistory: true,
      versions,
    };
  };

  const listExternalDocument = (doc: Document): ItemVersionList => {
    const rows = db.all<StoredDocVersionRow>(
      `SELECT dp.content_hash, MIN(COALESCE(dp.version_at, dp.created_at)) AS version_at
       FROM document_pages dp JOIN documents d ON d.id = dp.document_id
       WHERE dp.document_id = ? AND dp.deleted_at IS NULL AND dp.prior_reading = 0 AND dp.content_hash IS NOT NULL AND d.processing_version != 0
       GROUP BY dp.content_hash
       ORDER BY version_at DESC`,
      [doc.id],
    );
    const ordered: StoredDocVersionRow[] = [];
    const currentRow = rows.find((r) => r.content_hash === doc.contentHash);
    ordered.push(
      currentRow ?? {
        content_hash: doc.contentHash,
        version_at: doc.modifiedAt ?? doc.createdAt,
      },
    );
    for (const row of rows) {
      if (row.content_hash !== doc.contentHash) ordered.push(row);
    }
    const counts = ordered.length > 1 ? deps.citedCounts(doc.id) : new Map<string, number>();
    const canCompareText = TEXT_COMPARE_KINDS.has(doc.kind);
    const states = deps.checkStates
      ? deps.checkStates(
          ordered.map((row) => ({
            kind: "file" as const,
            documentId: doc.id,
            contentHash: row.content_hash,
          })),
        )
      : [];
    const versions: ItemVersion[] = ordered.map((row, index) => {
      const current = row.content_hash === doc.contentHash;
      return {
        id: `hash:${row.content_hash}`,
        number: null,
        name: null,
        actor: { kind: "disk", citedCount: counts.get(row.content_hash) ?? 0 },
        createdAt: row.version_at,
        current,
        canPutBack: false,
        canRename: false,
        canCompare: canCompareText && !current,
        autosave: false,
        check: deps.checkStates ? checkStateFromItem(states[index], false) : null,
      };
    });
    return {
      target: { kind: "document", id: doc.id },
      storeKind: "document",
      numbered: false,
      readOnlyHistory: true,
      versions,
    };
  };

  return {
    list(doc: Document): ItemVersionList {
      if (doc.kind === "web") return listWeb(doc);
      if (doc.kind === "pptx") return decks.list(doc);
      return listExternalDocument(doc);
    },

    async read(doc: Document, versionId: string): Promise<VersionContent> {
      if (doc.kind === "pptx") return decks.read(doc, versionId);
      if (!versionId.startsWith("hash:")) {
        throw new InvalidInputError({ key: "error.versions.unknownVersion" });
      }
      const contentHash = versionId.slice("hash:".length);
      const text = deps.readVersionText(doc.id, contentHash);
      if (!text) throw new NotFoundError({ key: "error.history.gone" });
      return { kind: "text", documentId: doc.id, text };
    },

    compare(doc: Document, versionId: string): MindComparison {
      if (!TEXT_COMPARE_KINDS.has(doc.kind)) {
        throw new InvalidInputError({ key: "error.versions.noCompare" });
      }
      if (!versionId.startsWith("hash:")) {
        throw new InvalidInputError({ key: "error.versions.unknownVersion" });
      }
      const contentHash = versionId.slice("hash:".length);
      const older = deps.readVersionText(doc.id, contentHash);
      const current = deps.readVersionText(doc.id, doc.contentHash);
      if (!older || !current) throw new NotFoundError({ key: "error.history.gone" });
      return comparePlainTextVersions(older.pages, current.pages);
    },

    async putBack(
      doc: Document,
      versionId: string,
      expectedHash?: string,
    ): Promise<PutBackVersionResult> {
      if (doc.kind !== "pptx") {
        throw new InvalidInputError({ key: "error.versions.cannotPutBack" });
      }
      return decks.putBack(doc, versionId, expectedHash);
    },
  };
}
