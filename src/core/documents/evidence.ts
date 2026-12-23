/**
 * What checks may use as evidence (#80). A check Run (check against
 * Documents, #96; verify, #97, #110) and a comparison table's cells
 * (#98) search the User's Documents as an Answer does, with the search Tool,
 * but leave out:
 * - IncarnaMind's own files (`Document.ownFile`): an export or a source pack
 *   would otherwise let a note support itself. Unless the User counts the
 *   Document ("Count it"), its Folder counts them, or Settings does.
 * - The User's own workings (`Document.notCited`): read to understand a
 *   Question, never evidence. Always, until the User cites them again.
 * - A Mind's own snapshot (`Document.yourNote`, #335): a note can't support
 *   itself. Always, in a check of that Mind.
 * - The document being checked, its earlier versions, and copies of either:
 *   any Document with one of its content fingerprints, at any path, and any
 *   that holds nearly all of the text of one of them (./textCopies). Always.
 * - A file the User checked before that holds at least a third of that text: an earlier draft would
 *   say again what the new one got wrong. Unless the User counts it, as it may be a source too,
 *   such as last quarter's report on the same template.
 *
 * Transcripts and saved web pages are sources and count. A file an outside agent handed over is
 * no source at all while it is Not cited (./sources): no search looks at it, an Answer's neither,
 * so none names it. Otherwise Answers search as they always did: nothing here is in their way.
 *
 * Left out is never hidden: a search also says which of the Documents left
 * out matched, and where, so a result can name them, with Count it.
 */

import type { Logger } from "../adapters";
import type {
  CheckedDocument,
  EvidenceExclusion,
  ExcludedEvidence,
  PassageSearchResult,
} from "../api";
import { InvalidInputError, isRecord } from "../errors";
import type { Database } from "../storage";
import type { CheckedFiles } from "./checkedFiles";
import { createEvidenceSnapshotCache } from "./evidenceCache";
import { PASSAGE_PARAMETERS } from "./passages";
import type { SearchedDocuments } from "./savedAgain";
import type { WindowedPassage } from "./search";
import type { EvidenceSearchToolOptions, Reranker, SearchToolParameters } from "./searchTool";
import type { TextCopies, TextVersion } from "./textCopies";

const EXCLUDED_DOCUMENTS = 4;

/**
 * How much a search looks at the Documents left out, to say where they
 * matched: as many Documents as the evidence can come from, each at its best
 * window, from few candidates. Room for every Document's whole window, so the
 * first two never keep the others from being named.
 */
const EXCLUDED_PARAMETERS: Partial<SearchToolParameters> = {
  candidates: 12,
  rerankPerList: 6,
  keywordRerankCandidates: 12,
  maxDocuments: EXCLUDED_DOCUMENTS,
  maxWindowsPerDocument: 1,
  maxPassages: EXCLUDED_DOCUMENTS * PASSAGE_PARAMETERS.windowSize,
};

interface PassageRow {
  passage_id: string;
  document_id: string;
  document_name: string;
  page_from: number | null;
  page_to: number | null;
  position: number;
  text: string;
}

/** What a check searches, resolved once when it starts: the same for each of its searches. */
export interface EvidenceScope {
  /** The Documents its searches look at: its Search scope without those left out. Null: every Document. */
  documentIds: string[] | null;
  /** The Documents in its Search scope that are left out, and why. */
  excluded: ReadonlyMap<string, EvidenceExclusion>;
}

/** What one of a check's searches found. */
export interface EvidenceSearch {
  /** The evidence, as the search Tool gives it to the model. */
  passages: WindowedPassage[];
  /** The Documents left out that matched too, the best first. */
  excluded: ExcludedEvidence[];
}

export interface EvidenceDependencies {
  db: Database;
  textCopies: Pick<TextCopies, "holding" | "importedRead" | "rememberImported">;
  checkedFiles: Pick<CheckedFiles, "sharing">;
  /** Settles once the files saved again are read, or waited for long enough (./savedAgain). */
  documentsCurrent(stop?: AbortSignal, within?: SearchedDocuments): Promise<void>;
  /** Settles once every Document's text is fingerprinted (`fillTextFingerprints`). */
  textFingerprinted(): Promise<void>;
  /**
   * The Units of the file a Note was imported from, by its SHA-256, read from the copy kept with
   * the Note as processing reads a Document; null when it can't be read. Null at once for a
   * file no Note was imported from.
   */
  readImported(sha256: string): Promise<readonly { text: string }[] | null> | null;
  log: Logger;
  /** Settings leaves IncarnaMind's own files out (`UserSettings.leaveOutOwnFiles`). */
  leaveOutOwnFiles(): boolean;
  /** The search Tool (see ./searchTool), reranked as Answers are unless `rerank` orders its hits. */
  search(query: string, options: EvidenceSearchToolOptions): Promise<WindowedPassage[]>;
  /** Hybrid search's best `limit` Passages, the best first, each alone and as search ranks it. */
  best(
    query: string,
    limit: number,
    documentIds: readonly string[] | undefined,
  ): Promise<WindowedPassage[]>;
}

export type Evidence = ReturnType<typeof createEvidence>;

/** A Passage as the core's interface gives it: without the search Tool's own fields. */
export const passageResult = (passage: WindowedPassage): PassageSearchResult => ({
  passageId: passage.passageId,
  documentId: passage.documentId,
  documentName: passage.documentName,
  pageFrom: passage.pageFrom,
  pageTo: passage.pageTo,
  position: passage.position,
  text: passage.text,
});

/**
 * Orders a search's hits by a reader that has read Passages already: those in `about` first, the
 * surest first, then the rest as search ranked them. A fused score is under 1 (reciprocal rank
 * fusion), so 1 and over is first.
 */
const orderedByReading =
  (about: ReadonlyMap<string, number>): Reranker =>
  async (_query, candidates) =>
    candidates
      .map((each) => {
        const sure = about.get(each.passageId);
        return sure === undefined ? each : { ...each, score: 1 + sure };
      })
      .sort((a, b) => b.score - a.score);

/** No Passage read ahead of a search: its hits stay as search ranks them. */
export const NOT_READ: ReadonlyMap<string, number> = new Map();

const AS_SEARCH_RANKS = orderedByReading(NOT_READ);

const inList = (column: string) => `${column} IN (SELECT value FROM json_each(?))`;

function parseList(value: unknown, what: string): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || !value.every((each) => typeof each === "string" && each !== "")) {
    throw new InvalidInputError(`${what} must be a list of non-empty strings.`);
  }
  return [...new Set(value as string[])];
}

/** The document being checked, from input: none when it isn't given. */
export function parseCheckedDocument(input: unknown): CheckedDocument {
  if (input === undefined || input === null) return {};
  if (!isRecord(input))
    throw new InvalidInputError("The document being checked must be an object.");
  const documentIds = parseList(input.documentIds, "The checked Documents");
  const contentHashes = parseList(input.contentHashes, "The checked fingerprints");
  const ownNoteMindIds = parseList(input.ownNoteMindIds, "The checked Minds");
  return {
    ...(documentIds && { documentIds }),
    ...(contentHashes && { contentHashes }),
    ...(ownNoteMindIds && { ownNoteMindIds }),
  };
}

export function createEvidence(deps: EvidenceDependencies) {
  const { db } = deps;
  const snapshot = createEvidenceSnapshotCache(db);

  /**
   * Every fingerprint of the document being checked: those given, and each
   * version of its Documents that IncarnaMind has: the current one, the old
   * ones whose text or Passages are still kept, and those retained.
   */
  const fingerprintsOf = (checked: CheckedDocument): string[] => {
    const rawIds = checked.documentIds ?? [];
    if (rawIds.length === 0) return [...new Set(checked.contentHashes ?? [])];
    const ids = JSON.stringify(rawIds);
    // Passages' two indexes each hold only live or only dropped rows: asked for both at once,
    // SQLite reads every Passage of the Library, seconds of the main process in a large one.
    const known = db.all<{ content_hash: string }>(
      `SELECT content_hash FROM documents WHERE ${inList("id")}
       UNION SELECT content_hash FROM document_pages
         WHERE ${inList("document_id")} AND content_hash IS NOT NULL
       UNION SELECT content_hash FROM passages
         WHERE ${inList("document_id")} AND deleted_at IS NULL AND content_hash IS NOT NULL
       UNION SELECT content_hash FROM passages
         WHERE ${inList("document_id")} AND deleted_at IS NOT NULL AND content_hash IS NOT NULL
       UNION SELECT content_hash FROM retained_versions
         WHERE ${inList("document_id")} AND deleted_at IS NULL`,
      [ids, ids, ids, ids, ids],
    );
    return [
      ...new Set([...(checked.contentHashes ?? []), ...known.map((row) => row.content_hash)]),
    ];
  };

  /**
   * The checked versions whose text is stored: of the checked Documents, and of any Document
   * with one of their fingerprints, so a file that isn't a Document is compared by its copy's
   * text. Once each, as the same bytes give the same text.
   */
  const checkedTexts = (fingerprints: readonly string[], ids: readonly string[]): TextVersion[] =>
    db
      .all<{ document_id: string; content_hash: string }>(
        `SELECT MIN(p.document_id) AS document_id, p.content_hash FROM document_pages p
         JOIN documents d ON d.id = p.document_id
         WHERE p.deleted_at IS NULL AND d.deleted_at IS NULL AND d.processing_version != 0 AND p.content_hash IS NOT NULL
           AND (${inList("p.document_id")} OR ${inList("p.content_hash")})
         GROUP BY p.content_hash`,
        [JSON.stringify(ids), JSON.stringify(fingerprints)],
      )
      .map((row) => ({ documentId: row.document_id, contentHash: row.content_hash }));

  /** Whether a version with this fingerprint has its text stored, as a live Document's. */
  const textStored = (sha256: string) =>
    db.get(
      `SELECT 1 FROM document_pages p JOIN documents d ON d.id = p.document_id
       WHERE p.content_hash = ? AND p.deleted_at IS NULL AND d.deleted_at IS NULL AND d.processing_version != 0 LIMIT 1`,
      [sha256],
    ) !== undefined;

  const importing = new Map<string, Promise<void>>();

  // Its check leaves out byte-for-byte copies only, as the check page says.
  const unread = (error?: unknown): null => {
    deps.log.warn("checks.importedFileUnread", {
      ...(error !== undefined && { error: error instanceof Error ? error.name : "unknown" }),
    });
    return null;
  };

  /**
   * Reads, once a session, each file a checked fingerprint names that a Note was imported from
   * and whose text no Document stores: the original never added, or deleted since (#2216).
   */
  const importedReads = (checked: CheckedDocument): Promise<void>[] =>
    (checked.contentHashes ?? []).flatMap((sha256) => {
      if (deps.textCopies.importedRead(sha256) || textStored(sha256)) return [];
      const going = importing.get(sha256);
      if (going) return [going];
      const units = deps.readImported(sha256);
      if (!units) return [];
      const read = units
        .then((each) => each ?? unread(), unread)
        .then((each) => {
          importing.delete(sha256);
          deps.textCopies.rememberImported(sha256, each);
        });
      importing.set(sha256, read);
      return [read];
    });

  return {
    /**
     * Settles once the files saved again are read (./savedAgain), and `scope` can tell every copy
     * of a checked file by its text. A check waits for it before taking its scope: Documents without a fingerprint (those an older version
     * stored, one restored since) are fingerprinted one a turn, not all at once on this thread,
     * and the file a checked Note was imported from is read on a worker when no Document holds
     * its text (#2216). It also settles when `stop` aborts, so a stopped check ends at once;
     * after the core closes, only that settles it. `checked` is asked only once the
     * fingerprints' wait settles, which it never does after the core closes, so nothing here
     * reads the closed database.
     */
    ready(
      stop?: AbortSignal,
      checked?: () => CheckedDocument,
      within?: SearchedDocuments,
    ): Promise<void> {
      const filled = Promise.resolve(deps.documentsCurrent(stop, within))
        .then(() => deps.textFingerprinted())
        .then(() => Promise.all(checked ? importedReads(checked()) : []))
        .then(() => {});
      if (!stop) return filled;
      if (stop.aborted) return Promise.resolve();
      return new Promise((resolve, reject) => {
        const end = () => resolve();
        stop.addEventListener("abort", end, { once: true });
        void filled.then(
          () => {
            stop.removeEventListener("abort", end);
            resolve();
          },
          (error: unknown) => {
            stop.removeEventListener("abort", end);
            reject(error);
          },
        );
      });
    },

    /**
     * The scope of a check: its Search scope (the Documents it resolves to,
     * or null for every Document) without the Documents left out of its
     * evidence, for the Mind being checked and the document being checked,
     * if any. The Mind is always left out of its own evidence (#335), so no
     * caller can forget it.
     *
     * `cited` are the Documents a watched sentence cites, left out with their copies: the watch
     * looks for others that say otherwise.
     */
    scope(
      mindId: string | null,
      documentIds: readonly string[] | null,
      checked: CheckedDocument = {},
      cited: readonly string[] = [],
    ): EvidenceScope {
      const excluded = new Map<string, EvidenceExclusion>();
      const snap = snapshot();
      // A file an agent cited by path is evidence for what cites it wherever it is (#3509): what
      // leaves a Document out of the check leaves it out too.
      const among =
        documentIds === null
          ? null
          : snap.citedByIds.length === 0
            ? documentIds
            : [...documentIds, ...snap.citedByIds];
      const amongSet = among === null ? null : new Set(among);
      const inScope = (id: string) => amongSet === null || amongSet.has(id);

      if (deps.leaveOutOwnFiles()) {
        for (const id of snap.ownFileExcluded) {
          if (inScope(id)) excluded.set(id, "own-file");
        }
      }

      for (const id of snap.ownWorkings) {
        if (inScope(id)) excluded.set(id, "own-workings");
      }

      const ownNoteMinds = new Set(checked.ownNoteMindIds ?? []);
      if (mindId !== null) ownNoteMinds.add(mindId);
      if (ownNoteMinds.size > 0 && snap.ownNoteDocs.length > 0) {
        // A copy's own snapshot is left out too, and its source's, all the way up the copy line.
        const line = new Set(ownNoteMinds);
        for (const id of line) {
          const source = snap.duplicatedFrom.get(id);
          if (source !== undefined && !line.has(source)) line.add(source);
        }
        for (const doc of snap.ownNoteDocs) {
          if (line.has(doc.mindId) && inScope(doc.id)) excluded.set(doc.id, "own-note");
        }
      }

      const checkedIds = [...(checked.documentIds ?? []), ...cited];
      const fingerprints = fingerprintsOf({ ...checked, documentIds: checkedIds });
      if (fingerprints.length > 0 || checkedIds.length > 0) {
        const scoped = among === null ? "" : `AND ${inList("d.id")}`;
        const scopeParams = among === null ? [] : [JSON.stringify(among)];
        const copies = db.all<{ id: string }>(
          `SELECT d.id FROM documents d
           WHERE d.deleted_at IS NULL AND (${inList("d.content_hash")} OR ${inList("d.id")})
             ${scoped}`,
          [JSON.stringify(fingerprints), JSON.stringify(checkedIds), ...scopeParams],
        );
        // Never evidence for this check, counted or not: the reasons that can't be undone win.
        for (const row of copies) excluded.set(row.id, "checked-document");
        const sameText = deps.textCopies.holding(
          checkedTexts(fingerprints, checkedIds),
          among,
          new Set(copies.map((row) => row.id)),
          checked.contentHashes,
        );
        for (const id of sameText) excluded.set(id, "same-text");
        const sharing = deps.checkedFiles.sharing(
          () => checkedTexts(fingerprintsOf(checked), checked.documentIds ?? []),
          (id) => inScope(id) && !excluded.has(id) && !snap.counted.has(id),
          checked.contentHashes,
        );
        for (const id of sharing) excluded.set(id, "shared-text");
      }

      if (excluded.size === 0) {
        return { documentIds: documentIds === null ? null : [...documentIds], excluded };
      }
      const every =
        documentIds ??
        db
          .all<{ id: string }>("SELECT id FROM documents WHERE deleted_at IS NULL")
          .map((row) => row.id);
      return { documentIds: every.filter((id) => !excluded.has(id)), excluded };
    },

    /**
     * One of a check's searches: the search Tool over its scope, then, if
     * any Documents are left out, a small search of those, for where they matched.
     *
     * `about` is how the search's hits are ordered without the reranking model: the Passages a
     * decision model that read the sentence found to be about it, each with how surely, come
     * first, the surest first, and the rest follow as search ranks them (#2532). Absent, the
     * reranking model orders them, for a person who reads the best few.
     */
    async search(
      query: string,
      scope: EvidenceScope,
      signal?: AbortSignal,
      options?: { about?: ReadonlyMap<string, number>; checkRank?: boolean },
    ): Promise<EvidenceSearch> {
      const extra: Pick<EvidenceSearchToolOptions, "rerank" | "checkRank"> = {
        ...(options?.about && { rerank: orderedByReading(options.about) }),
        ...(options?.checkRank && { checkRank: true }),
      };
      const passages = await deps.search(query, {
        documentIds: scope.documentIds ?? undefined,
        signal,
        ...extra,
      });
      return { passages, excluded: await excludedMatches(query, scope, signal, extra) };
    },

    /**
     * A search for a reader that reads every Passage it is given: the `limit` Passages hybrid
     * search ranks highest over the scope, the best first, with no reranker to order them and
     * no neighbours beside them; then the small search of the Documents left out, as search ranks
     * them too.
     */
    async best(
      query: string,
      scope: EvidenceScope,
      limit: number,
      signal?: AbortSignal,
    ): Promise<EvidenceSearch> {
      const passages = await deps.best(query, limit, scope.documentIds ?? undefined);
      const extra = { rerank: AS_SEARCH_RANKS, checkRank: true };
      return { passages, excluded: await excludedMatches(query, scope, signal, extra) };
    },
  };

  /** Where the Documents a check leaves out matched `query`, the best first: a small search of them. */
  async function excludedMatches(
    query: string,
    scope: EvidenceScope,
    signal?: AbortSignal,
    extra?: Pick<EvidenceSearchToolOptions, "rerank" | "checkRank">,
  ): Promise<ExcludedEvidence[]> {
    if (scope.excluded.size === 0) return [];
    const matched = await deps.search(query, {
      documentIds: [...scope.excluded.keys()],
      parameters: EXCLUDED_PARAMETERS,
      signal,
      ...extra,
    });
    // The search Tool gives its Passages by Document, the best Document first.
    const byDocument = new Map<string, ExcludedEvidence>();
    const add = (passage: PassageSearchResult) => {
      const reason = scope.excluded.get(passage.documentId);
      if (!reason) return;
      const entry = byDocument.get(passage.documentId) ?? {
        documentId: passage.documentId,
        documentName: passage.documentName,
        reason,
        passages: [],
      };
      entry.passages.push(passage);
      byDocument.set(passage.documentId, entry);
    };
    for (const passage of matched) add(passageResult(passage));
    // Search shows the Passages of identical files once (see `distinctPassages`): each copy
    // left out is named too, where the one shown matched.
    for (const found of [...byDocument.values()]) {
      for (const copy of copiesOf(found, scope.excluded)) add(copy);
    }
    return [...byDocument.values()];
  }

  /** The same Passages in the other Documents left out that hold the same file as `found`. */
  function copiesOf(
    found: ExcludedEvidence,
    excluded: ReadonlyMap<string, EvidenceExclusion>,
  ): PassageSearchResult[] {
    const others = [...excluded.keys()].filter((id) => id !== found.documentId);
    if (others.length === 0) return [];
    return db
      .all<PassageRow>(
        `SELECT p.id AS passage_id, p.document_id, d.name AS document_name, p.page_from,
           p.page_to, p.position, p.text
         FROM passages p JOIN documents d ON d.id = p.document_id
         WHERE d.deleted_at IS NULL AND d.processing_version != 0 AND p.deleted_at IS NULL AND ${inList("d.id")}
           AND d.content_hash = (SELECT content_hash FROM documents WHERE id = ?)
           AND p.content_hash = d.content_hash AND ${inList("p.position")}
         ORDER BY d.created_at, d.rowid, p.position`,
        [
          JSON.stringify(others),
          found.documentId,
          JSON.stringify(found.passages.map((passage) => passage.position)),
        ],
      )
      .map((row) => ({
        passageId: row.passage_id,
        documentId: row.document_id,
        documentName: row.document_name,
        pageFrom: row.page_from,
        pageTo: row.page_to,
        position: row.position,
        text: row.text,
      }));
  }
}
