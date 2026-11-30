import type { MessageKey, MessageParams } from "../../shared/i18n";
import { sameName } from "../../shared/names";
import { targetHash } from "../../shared/proposals";
import { parseUnreadParts } from "../../shared/unreadFiles";
import { estimateTokens, head } from "../answers/context";
import type { DocumentKind } from "../api";
import { notReadLineOfParts } from "../documents/notRead";
import { InvalidInputError } from "../errors";
import type { Language } from "../language";
import { ORGANIZE_PASSAGES } from "../library/excerpt";
import {
  bestClustering,
  CLEAR,
  CLUSTERS,
  type Clustering,
  centred,
  dot,
  nearestMembers,
  silhouette,
} from "../library/plan";
import { storedDocumentVectors } from "../library/vectors";
import type { OrganizeReviewProposal, OrganizeReviewRun, TagsProposal } from "../organizeReview";
import type { OrganizeReviewFolder } from "../organizeReview/types";
import type { Database } from "../storage";
import { offeredKinds } from "../tags/about";
import { BATCH_EXCERPT_TOKENS, excerptFromPassages, kindId, kindOfId } from "../tags/classify";
import { kindName } from "../tags/kinds";
import { READ_PART_TOKENS } from "./access";
import { AgentRefusedError } from "./refusals";
import {
  DEFAULT_RESULT_BOUND,
  ensureResultFits,
  fitWhile,
  type ResultBound,
  resultFits,
  resultSize,
  safeSlice,
} from "./resultBound";

/**
 * The most Documents one normal list_sorting answer holds and one propose_sorting call takes. An
 * answer holds fewer when its excerpts reach `READ_PART_TOKENS`, so a small Library comes whole
 * and a group is never split across pages by a count (#3626).
 */
export const SORTING_MOST = 40;
/**
 * Libraries past this size use compact proportional sampling, local Folder-only propagation, and
 * compact model kind-tagging batches so large Libraries finish well within time (#2737). Libraries
 * at or below this size keep the uncompacted full-reading path unchanged.
 */
export const LARGE_SORTING_FROM = 200;
/** Compact kind-tagging batches hold more Documents because each needs only name and short excerpt. */
const TAG_BATCH_MOST = 80;
/** Cap sample clusters so every cluster of >= 3 Documents gets >= 3 representatives in Round 1 (#2737). */
const SAMPLE_CLUSTERS_MAX = 12;
/** Floor for per-Document excerpt sizing when fitting a large-Library batch onto one page (#2737). */
const MIN_EXCERPT_TOKENS = 60;
const MIN_TAG_EXCERPT_TOKENS = 35;
const HARD_MIN_EXCERPT_TOKENS = 20;
/** How many separate rounds a Document may be served and omitted before stopping retries. */
const MAX_OMISSIONS = 2;

type Choice = { id: string; name: string };
type FolderScopeChoice = Choice & { parentId?: string | null };
type Waiting = {
  id: string;
  name: string;
  kind: DocumentKind;
  folderId: string | null;
  version: string;
  notRead?: string;
};
type WaitingRow = Waiting & {
  content_hash: string | null;
  status: string;
  embedding_model: string | null;
  assignmentSource: string | null;
  unread_parts: string | null;
};
type CopiedWaitingRow = WaitingRow & {
  suggestedFolderId: string | null;
};
type Scope = {
  pairingId: string;
  targetKey?: string;
  documents: string[];
  folders: FolderScopeChoice[];
  shareTagNames: boolean;
};

/** What propose_sorting took: how many wait now, and, past `SORTING_MOST`, what to send again. */
export interface SortingTaken {
  waiting: number;
  left?: string;
}

export interface SortingBatch {
  documents: (Waiting & { text: string })[];
  /** How many wait in all, on every page (#3610). */
  total: number;
  folders: Choice[];
  tags: Choice[];
  next: string | null;
  /** Present on compact kind-tagging batches whose Folders are already suggested (#2737). */
  tagsOnly?: true;
  note?: string;
}

/** Neither a Folder nor a Tag: nothing fits the Document, and nothing waits for it. */
export interface SortingProposal {
  documentId: string;
  version: string;
  folderId?: string;
  /** A Folder's name, made at Confirm where the Document is now (#3610). */
  newFolder?: string;
  tagIds?: string[];
  /** Tags' names, made at Confirm (#3610). */
  newTags?: string[];
}

type SamplePlacement =
  | { kind: "folder"; folderId: string }
  | { kind: "newFolder"; name: string; description: string; parentId: string | null };

interface LargeSession {
  scopeKey: string;
  ids: string[];
  indexById: Map<string, number>;
  /** Each Document's version when its vector was read into this session. */
  versions: Map<string, string>;
  vectors: Float32Array[];
  clustering: Clustering;
  sampleIds: string[];
  sampleSet: Set<string>;
  sampleDecisions: Map<string, { placement: SamplePlacement | null; version: string }>;
  servedAllSample: boolean;
  propagated: boolean;
  /** Documents whose Folder was copied locally (`origin: "library"`) and still need model Tags. */
  needsKindTags: Set<string>;
  roundPool: string[] | null;
  roundKind: "sample" | "unfiled" | "tags";
  /** Documents served in the current round, keyed by id -> served version. */
  servedVersions: Map<string, string>;
  submittedInRound: boolean;
  /** Separate rounds a Document was served and omitted at the same version. */
  omittedCount: Map<string, { version: string; count: number }>;
}

const MAX_TAGS = 20;

const samePlacement = (a: SamplePlacement, b: SamplePlacement): boolean => {
  if (a.kind !== b.kind) return false;
  if (a.kind === "folder" && b.kind === "folder") return a.folderId === b.folderId;
  if (a.kind === "newFolder" && b.kind === "newFolder") {
    return (
      a.parentId === b.parentId &&
      sameName(a.name.trim().replace(/\s+/g, " "), b.name.trim().replace(/\s+/g, " "))
    );
  }
  return false;
};

/**
 * Picks `total` Documents proportionally across clusters (largest-remainder), keeping at least one
 * from each non-empty cluster while `members.length <= total`, ordered round-robin from largest
 * cluster to smallest so major areas appear in proportion instead of small clusters taking slots.
 */
function proportionalSample(members: readonly number[][], total: number): number[] {
  const nonEmpty = members
    .map((cluster, at) => ({ cluster, at }))
    .filter(({ cluster }) => cluster.length > 0)
    .sort((a, b) => b.cluster.length - a.cluster.length || a.at - b.at);
  const count = nonEmpty.reduce((sum, { cluster }) => sum + cluster.length, 0);
  if (count <= total) return nonEmpty.flatMap(({ cluster }) => cluster);
  // Give every cluster of >= 3 Documents at least 3 representatives when the sample fits them,
  // matching the 3-Document minimum for naming a new Folder (#2737).
  const minSum3 = nonEmpty.reduce((sum, { cluster }) => sum + Math.min(cluster.length, 3), 0);
  const useFloor3 = minSum3 <= total;
  const quotas = nonEmpty.map(({ cluster }) => {
    const exact = (cluster.length / count) * total;
    const floor = useFloor3
      ? Math.min(cluster.length, 3)
      : nonEmpty.length <= total
        ? Math.min(cluster.length, 1)
        : 0;
    const base = Math.min(cluster.length, Math.max(floor, Math.floor(exact)));
    return { cluster, exact, floor, quota: base };
  });
  let assigned = quotas.reduce((sum, entry) => sum + entry.quota, 0);
  while (assigned > total) {
    const pick = quotas
      .filter((entry) => entry.quota > entry.floor)
      .sort((a, b) => a.exact - a.quota - (b.exact - b.quota))[0];
    if (!pick) break;
    pick.quota--;
    assigned--;
  }
  while (assigned < total) {
    const pick = quotas
      .filter((entry) => entry.quota < entry.cluster.length)
      .sort((a, b) => b.exact - b.quota - (a.exact - a.quota))[0];
    if (!pick) break;
    pick.quota++;
    assigned++;
  }
  const out: number[] = [];
  for (let round = 0; out.length < total; round++) {
    let took = false;
    for (const { cluster, quota } of quotas) {
      if (round >= quota) continue;
      const at = cluster[round];
      if (at === undefined) continue;
      out.push(at);
      took = true;
      if (out.length === total) break;
    }
    if (!took) break;
  }
  return out;
}

export function createAgentSorting(
  db: Database,
  language: () => Language,
  propose: (run: OrganizeReviewRun, rows: OrganizeReviewProposal[]) => number,
  say: (key: MessageKey, values?: MessageParams) => string,
  options?: {
    proposeTags?: (run: OrganizeReviewRun, rows: readonly TagsProposal[]) => number;
    offeredFolders?: () => OrganizeReviewFolder[];
    embedding?: { enabled(): boolean; readonly id: string };
  },
) {
  const refuse = () => new AgentRefusedError("invalid", say("agents.sorting.invalid"));
  const WAITING = `FROM documents d
       LEFT JOIN document_groups g ON g.document_id = d.id AND g.deleted_at IS NULL
       WHERE d.id IN (SELECT value FROM json_each(?)) AND d.deleted_at IS NULL
         AND d.meeting_mind_id IS NULL AND d.status IN ('ready', 'embedding', 'waiting-for-model')
         AND (g.id IS NULL OR g.status IN ('waiting','pending','failed')
              OR d.tagging_status IN ('pending','waiting-for-provider','off','failed'))
         AND NOT EXISTS (SELECT 1 FROM organize_review_items i WHERE i.document_id = d.id
             AND i.deleted_at IS NULL AND (i.state = 'open' OR i.content_hash IS d.content_hash))`;

  const sessions = new Map<string, LargeSession>();
  const MAX_SESSIONS = 8;

  const hydrate = <T extends WaitingRow>(rows: T[]): T[] =>
    rows.map((row) => ({
      ...row,
      version: targetHash(JSON.stringify([row.id, row.name, row.content_hash, row.version])),
    }));

  function waiting(ids: string[], after: string, most: number): WaitingRow[] {
    return hydrate(
      db.all<WaitingRow>(
        `SELECT d.id, d.name, d.kind, d.content_hash, d.status, d.embedding_model, d.unread_parts,
                g.group_id AS folderId, g.source AS assignmentSource,
                coalesce(g.request_id, '') AS version
         ${WAITING} AND d.id > ? ORDER BY d.id LIMIT ?`,
        [JSON.stringify(ids), after, BigInt(most)],
      ),
    );
  }

  function allWaiting(ids: string[]): WaitingRow[] {
    return hydrate(
      db.all<WaitingRow>(
        `SELECT d.id, d.name, d.kind, d.content_hash, d.status, d.embedding_model, d.unread_parts,
                g.group_id AS folderId, g.source AS assignmentSource,
                coalesce(g.request_id, '') AS version
         ${WAITING} ORDER BY d.id`,
        [JSON.stringify(ids)],
      ),
    );
  }

  /**
   * Open `origin = 'library'` Folder-only rows from this session that still have zero Tags and
   * haven't been edited by the User: ready for the model to read compact excerpts and assign kinds.
   */
  function copiedWaiting(ids: readonly string[]): CopiedWaitingRow[] {
    if (ids.length === 0) return [];
    const raw = db.all<CopiedWaitingRow>(
      `SELECT d.id, d.name, d.kind, d.content_hash, d.status, d.embedding_model, d.unread_parts,
              g.group_id AS folderId,
              CASE WHEN i.placement = 'folder' THEN i.group_id ELSE i.folder_id END AS suggestedFolderId,
              g.source AS assignmentSource,
              coalesce(g.request_id, '') AS version
       FROM documents d
       JOIN organize_review_items i ON i.document_id = d.id
         AND i.deleted_at IS NULL AND i.state = 'open'
         AND i.origin = 'library' AND i.edited = 0
         AND i.placement IN ('folder', 'newFolder')
       LEFT JOIN document_groups g ON g.document_id = d.id AND g.deleted_at IS NULL
       WHERE d.id IN (SELECT value FROM json_each(?)) AND d.deleted_at IS NULL
         AND d.meeting_mind_id IS NULL AND d.status IN ('ready', 'embedding', 'waiting-for-model')
         AND NOT EXISTS (
           SELECT 1 FROM organize_review_tags t WHERE t.item_id = i.id AND t.deleted_at IS NULL
         )
       ORDER BY d.id`,
      [JSON.stringify(ids)],
    );
    return hydrate(raw);
  }

  function currentVersions(ids: readonly string[]): Map<string, string> {
    if (ids.length === 0) return new Map();
    const rows = db.all<{
      id: string;
      name: string;
      content_hash: string | null;
      version: string;
    }>(
      `SELECT d.id, d.name, d.content_hash, coalesce(g.request_id, '') AS version
       FROM documents d
       LEFT JOIN document_groups g ON g.document_id = d.id AND g.deleted_at IS NULL
       WHERE d.id IN (SELECT value FROM json_each(?)) AND d.deleted_at IS NULL`,
      [JSON.stringify(ids)],
    );
    return new Map(
      rows.map((row) => [
        row.id,
        targetHash(JSON.stringify([row.id, row.name, row.content_hash, row.version])),
      ]),
    );
  }

  // Key sessions by pairing + organize target so deleting or adding an unrelated Document
  // mid-session does not drop pending copied-Tag work; each call intersects with current reach.
  const scopeKeyOf = (scope: Scope) =>
    targetHash(JSON.stringify([scope.pairingId, scope.targetKey ?? "all"]));

  const isSkipped = (session: LargeSession, id: string, version: string) => {
    const rec = session.omittedCount.get(id);
    return rec !== undefined && rec.version === version && rec.count >= MAX_OMISSIONS;
  };

  const wasOmitted = (session: LargeSession, id: string, version: string) => {
    const rec = session.omittedCount.get(id);
    return rec !== undefined && rec.version === version && rec.count > 0;
  };

  function recordOmission(session: LargeSession, id: string, version: string) {
    const prev = session.omittedCount.get(id);
    const count = prev && prev.version === version ? prev.count + 1 : 1;
    session.omittedCount.set(id, { version, count });
  }

  function hasOpenReviewInScope(scope: Scope): boolean {
    return !!db.get(
      `SELECT 1 FROM organize_review_items i
       WHERE i.state = 'open' AND i.deleted_at IS NULL
         AND i.document_id IN (SELECT value FROM json_each(?)) LIMIT 1`,
      [JSON.stringify(scope.documents)],
    );
  }

  /**
   * Open proposed Folders already waiting in Suggestions for Documents inside `scope`, never
   * exposing proposed Folders from outside the pairing's reach.
   */
  function scopedOfferedFolders(scope: Scope): OrganizeReviewFolder[] {
    if (!options?.offeredFolders) return [];
    const liveIds = new Set(scope.folders.map((folder) => folder.id));
    const scopeJson = JSON.stringify(scope.documents);
    return options.offeredFolders().filter((folder) => {
      if (folder.parentNewFolderId !== null) return false;
      if (folder.parentId !== null && !liveIds.has(folder.parentId)) return false;
      if (
        scope.folders.some(
          (live) => (live.parentId ?? null) === folder.parentId && sameName(live.name, folder.name),
        )
      )
        return false;
      return !!db.get(
        `SELECT 1 FROM organize_review_items i
         WHERE i.folder_id = ? AND i.placement = 'newFolder'
           AND i.state = 'open' AND i.deleted_at IS NULL
           AND i.document_id IN (SELECT value FROM json_each(?)) LIMIT 1`,
        [folder.id, scopeJson],
      );
    });
  }

  function folderChoices(scope: Scope, includeOffered: boolean): Choice[] {
    const live = scope.folders.map(({ id, name }) => ({ id, name }));
    if (!includeOffered) return live;
    const offered = scopedOfferedFolders(scope).map(({ id, name }) => ({ id, name }));
    return [...live, ...offered];
  }

  function choices(scope: Scope): Choice[] {
    const kinds: Choice[] = offeredKinds(db).map((kind) => ({
      id: kindId(kind),
      name: kindName(kind, language()),
    }));
    if (!scope.shareTagNames) return kinds;
    const tags = db.all<Choice>(
      `SELECT DISTINCT t.id, t.name FROM tags t JOIN document_tags dt ON dt.tag_id = t.id
       WHERE dt.document_id IN (SELECT value FROM json_each(?)) AND dt.deleted_at IS NULL
         AND t.deleted_at IS NULL AND t.kind IS NULL ORDER BY t.name, t.id`,
      [JSON.stringify(scope.documents)],
    );
    return [...kinds, ...tags];
  }

  function startLargeSession(scopeKey: string, rows: WaitingRow[]): LargeSession {
    const vectors = centred(storedDocumentVectors(db, rows, options?.embedding));
    const most = Math.min(SAMPLE_CLUSTERS_MAX, Math.floor(vectors.length / 5));
    const clustering = bestClustering(vectors, CLUSTERS.min, most);
    const sampleIndices = proportionalSample(
      nearestMembers(vectors, clustering, vectors.length),
      Math.min(SORTING_MOST, vectors.length),
    );
    const ids = rows.map((row) => row.id);
    const sampleIds = sampleIndices.map((at) => ids[at] as string);
    return {
      scopeKey,
      ids,
      indexById: new Map(ids.map((id, at) => [id, at])),
      versions: new Map(rows.map((row) => [row.id, row.version])),
      vectors,
      clustering,
      sampleIds,
      sampleSet: new Set(sampleIds),
      sampleDecisions: new Map(),
      servedAllSample: false,
      propagated: false,
      needsKindTags: new Set(),
      roundPool: null,
      roundKind: "sample",
      servedVersions: new Map(),
      submittedInRound: false,
      omittedCount: new Map(),
    };
  }

  function buildBatch(
    rows: WaitingRow[],
    after: string,
    total: number,
    folders: Choice[],
    tags: Choice[],
    compact = false,
    order?: readonly string[],
    maxDocs = SORTING_MOST,
    minExcerpt = MIN_EXCERPT_TOKENS,
    extra: { tagsOnly?: true; note?: string } = {},
    bound: ResultBound = DEFAULT_RESULT_BOUND,
  ): SortingBatch {
    let start = 0;
    if (after !== "") {
      if (order) {
        const cursorPos = order.indexOf(after);
        if (cursorPos >= 0) {
          const posById = new Map(order.map((id, idx) => [id, idx]));
          const nextIdx = rows.findIndex((row) => (posById.get(row.id) ?? -1) > cursorPos);
          start = nextIdx >= 0 ? nextIdx : rows.length;
        } else {
          const at = rows.findIndex((row) => row.id === after);
          start = at >= 0 ? at + 1 : 0;
        }
      } else {
        const nextIdx = rows.findIndex((row) => row.id > after);
        start = nextIdx >= 0 ? nextIdx : rows.length;
      }
    }
    const slice = rows.slice(start, start + maxDocs + 1);
    const pageRows = slice.slice(0, maxDocs);
    const makeEnvelope = (
      keptFolders: typeof folders,
      keptTags: typeof tags,
      docs: SortingBatch["documents"] = [],
      nextId: string | null = slice[0]?.id ?? "",
    ) => ({
      ...extra,
      total,
      folders: keptFolders,
      tags: keptTags,
      next: nextId,
      documents: docs,
    });
    let shownFolders = folders;
    let shownTags = tags;
    const trimmedLists: string[] = [];
    if (!resultFits(makeEnvelope(shownFolders, shownTags), bound)) {
      const fFit = fitWhile(folders.length, (n) => makeEnvelope(folders.slice(0, n), []), bound);
      shownFolders = folders.slice(0, fFit.count);
      const tFit = fitWhile(
        tags.length,
        (n) => makeEnvelope(shownFolders, tags.slice(0, n)),
        bound,
      );
      shownTags = tags.slice(0, tFit.count);
      if (shownFolders.length < folders.length) trimmedLists.push("folders");
      if (shownTags.length < tags.length) trimmedLists.push("tags");
    }
    const base = resultSize(makeEnvelope(shownFolders, shownTags));
    let size = { tokens: base.tokens, bytes: base.bytes };
    const perDocBudget =
      compact && pageRows.length > 0
        ? Math.floor((Math.min(READ_PART_TOKENS, bound.tokens) - size.tokens) / pageRows.length)
        : null;
    const documents: SortingBatch["documents"] = [];
    for (const row of pageRows) {
      const parsedParts = parseUnreadParts(row.unread_parts);
      const notRead = notReadLineOfParts(
        parsedParts,
        row.unread_parts !== null && parsedParts === null,
      );
      const publicRow: Waiting = {
        id: row.id,
        name: row.name,
        kind: row.kind,
        folderId: row.folderId,
        version: row.version,
        ...(notRead && { notRead }),
      };
      const passages = db.all<{ text: string }>(
        "SELECT text FROM passages WHERE document_id = ? AND deleted_at IS NULL ORDER BY position LIMIT ?",
        [row.id, BigInt(ORGANIZE_PASSAGES)],
      );
      const fullText = excerptFromPassages(
        passages.map((p) => p.text),
        BATCH_EXCERPT_TOKENS,
      );
      let text = fullText;
      if (perDocBudget !== null) {
        const metaCost = estimateTokens(JSON.stringify({ ...publicRow, text: "" })) + 5;
        let textCap = Math.max(minExcerpt, perDocBudget - metaCost);
        if (estimateTokens(fullText) > textCap) text = head(fullText, textCap);
        while (
          estimateTokens(JSON.stringify({ ...publicRow, text })) + 1 > perDocBudget &&
          textCap > HARD_MIN_EXCERPT_TOKENS
        ) {
          textCap = Math.max(HARD_MIN_EXCERPT_TOKENS, textCap - 15);
          text = head(fullText, textCap);
        }
      }
      let doc = { ...publicRow, text };
      let cost = resultSize(doc);
      if (
        documents.length > 0 &&
        (size.tokens + cost.tokens + 1 > bound.tokens || size.bytes + cost.bytes + 1 > bound.bytes)
      ) {
        break;
      }
      if (
        documents.length === 0 &&
        (size.tokens + cost.tokens + 1 > bound.tokens || size.bytes + cost.bytes + 1 > bound.bytes)
      ) {
        const fitted = fitWhile(
          text.length,
          (chars) => ({
            ...extra,
            documents: [{ ...publicRow, text: safeSlice(text, chars) }],
            total,
            folders: shownFolders,
            tags: shownTags,
            next: slice.length > 1 ? publicRow.id : null,
          }),
          bound,
        );
        doc = fitted.result.documents[0] ?? { ...publicRow, text: "" };
        cost = resultSize(doc);
      }
      documents.push(doc);
      size = { tokens: size.tokens + cost.tokens + 1, bytes: size.bytes + cost.bytes + 1 };
    }
    const listNotice =
      trimmedLists.length > 0
        ? `Shortened ${trimmedLists.join(", ")} to fit the result size limit. See all Folders and Tags in IncarnaMind.`
        : undefined;
    return ensureResultFits(
      {
        ...extra,
        documents,
        total,
        folders: shownFolders,
        tags: shownTags,
        next: slice.length > documents.length ? (documents.at(-1)?.id ?? null) : null,
        ...(listNotice !== undefined && { left: listNotice }),
      },
      bound,
    );
  }

  /**
   * Step 4 of Organize's planner (../library/plan): copy unanimous Folder placements locally as
   * IncarnaMind's own Suggestions with zero copied Tags. The model reads copied Documents in
   * compact batches afterward to assign their kind Tags.
   */
  function propagateFromSample(
    active: LargeSession,
    waitingNow: WaitingRow[],
    liveFolders: ReadonlySet<string>,
  ): number {
    const { clustering, vectors, ids, sampleSet, sampleDecisions, versions } = active;
    const sampledIndices = ids
      .map((id, at) => (sampleSet.has(id) ? at : -1))
      .filter((at) => at >= 0);
    const liveSampleVersions = currentVersions(active.sampleIds);
    const validDecision = (sampleId: string): SamplePlacement | null => {
      const entry = sampleDecisions.get(sampleId);
      if (!entry?.placement) return null;
      if (liveSampleVersions.get(sampleId) !== entry.version) return null;
      return entry.placement;
    };

    const clusterPlace: (SamplePlacement | null)[] = clustering.centres.map((_, cluster) => {
      const members = sampledIndices.filter((at) => clustering.assignment[at] === cluster);
      if (members.length === 0) return null;
      const decisions = members.map((at) => validDecision(ids[at] as string));
      const first = decisions[0];
      if (!first) return null;
      if (!decisions.every((d) => d !== null && samePlacement(d, first))) return null;
      return first;
    });

    const propagatedRows: OrganizeReviewProposal[] = [];
    for (const doc of waitingNow) {
      if (sampleSet.has(doc.id)) continue;
      if (doc.assignmentSource === "user") continue;
      if (isSkipped(active, doc.id, doc.version)) continue;
      if (versions.get(doc.id) !== doc.version) continue;
      const at = active.indexById.get(doc.id);
      if (at === undefined) continue;
      const own = clustering.assignment[at] ?? 0;
      const place = clusterPlace[own];
      if (!place) continue;
      if (place.kind === "folder" && !liveFolders.has(place.folderId)) continue;
      if (place.kind === "newFolder" && place.parentId !== null && !liveFolders.has(place.parentId))
        continue;
      const elsewhere = clustering.centres.filter((_, cluster) => {
        const other = clusterPlace[cluster];
        return cluster !== own && !(other && samePlacement(other, place));
      });
      const vector = vectors[at] as Float32Array;
      let nearest = -1;
      let bestSim = Number.NEGATIVE_INFINITY;
      for (const sampled of sampledIndices) {
        const sim = dot(vector, vectors[sampled] as Float32Array);
        if (sim > bestSim) {
          bestSim = sim;
          nearest = sampled;
        }
      }
      const nearestDecision = nearest >= 0 ? validDecision(ids[nearest] as string) : null;
      if (
        silhouette(vector, clustering.centres[own] as Float32Array, elsewhere) < CLEAR ||
        !nearestDecision ||
        !samePlacement(nearestDecision, place)
      )
        continue;
      propagatedRows.push({
        documentId: doc.id,
        contentHash: doc.content_hash,
        placement: place,
        tags: [],
      });
    }
    if (propagatedRows.length === 0) return 0;
    // Marked as IncarnaMind's own Suggestions (not the agent's) and subject to the user-filed guard.
    const written = propose({ origin: "library" }, propagatedRows);
    if (written > 0 && options?.proposeTags) {
      const stillOpen = copiedWaiting(propagatedRows.map((row) => row.documentId));
      for (const row of stillOpen) active.needsKindTags.add(row.id);
    }
    return written;
  }

  function pendingCopiedTags(scope: Scope, session: LargeSession): CopiedWaitingRow[] {
    if (!options?.proposeTags || session.needsKindTags.size === 0) return [];
    const allowed = new Set(scope.documents);
    const ids = [...session.needsKindTags].filter((id) => allowed.has(id));
    if (ids.length === 0) return [];
    const live = copiedWaiting(ids);
    const liveSet = new Set(live.map((row) => row.id));
    for (const id of ids) {
      if (!liveSet.has(id)) session.needsKindTags.delete(id);
    }
    return live.filter((row) => !isSkipped(session, row.id, row.version));
  }

  return {
    list(scope: Scope, after = "", bound: ResultBound = DEFAULT_RESULT_BOUND): SortingBatch {
      if (typeof after !== "string" || after.length > 100) throw refuse();
      const key = scopeKeyOf(scope);
      const all = allWaiting(scope.documents);

      let session = sessions.get(key) ?? null;
      if (session) {
        const hasCopied = session.propagated && pendingCopiedTags(scope, session).length > 0;
        if (
          (all.length === 0 && !hasCopied) ||
          (session.propagated && !hasOpenReviewInScope(scope))
        ) {
          sessions.delete(key);
          session = null;
        }
      }

      if (!session && all.length > LARGE_SORTING_FROM) {
        if (sessions.size >= MAX_SESSIONS) {
          const oldest = sessions.keys().next().value;
          if (oldest !== undefined) sessions.delete(oldest);
        }
        session = startLargeSession(key, all);
        sessions.set(key, session);
      }

      if (session) {
        if (after === "" && session.servedVersions.size > 0) {
          if (session.submittedInRound) {
            if (session.roundKind === "sample") {
              // Omitted sample Documents are NOT skipped: small areas may need their cluster
              // siblings in Round 2 to form a Folder.
              if (!session.propagated && session.servedAllSample) session.propagated = true;
            } else if (session.roundKind === "unfiled") {
              const waitingById = new Map(all.map((row) => [row.id, row]));
              for (const [servedId, servedVersion] of session.servedVersions) {
                const still = waitingById.get(servedId);
                if (still && still.version === servedVersion) {
                  recordOmission(session, servedId, servedVersion);
                }
              }
            } else if (session.roundKind === "tags") {
              // Compact tag batches let the model skip Documents that fit no listed Tag; retire
              // only versions actually shown so a Document renamed mid-batch stays eligible.
              const liveCopied = new Map(
                pendingCopiedTags(scope, session).map((row) => [row.id, row.version]),
              );
              for (const [servedId, servedVersion] of session.servedVersions) {
                const liveVersion = liveCopied.get(servedId);
                if (liveVersion === undefined || liveVersion === servedVersion) {
                  session.needsKindTags.delete(servedId);
                }
              }
            }
            session.servedVersions.clear();
            session.submittedInRound = false;
            session.roundPool = null;
          } else {
            // Fresh list from the top without a submission resets omission retries for a new request.
            session.omittedCount.clear();
            session.roundPool = null;
          }
        }

        const remaining = all.filter((row) => !isSkipped(session, row.id, row.version));
        const copiedPending = session.propagated ? pendingCopiedTags(scope, session) : [];
        const totalWaiting = remaining.length + copiedPending.length;

        if (totalWaiting === 0) {
          sessions.delete(key);
          return {
            documents: [],
            total: 0,
            folders: folderChoices(scope, true),
            tags: choices(scope),
            next: null,
          };
        }

        if (!session.propagated && remaining.length > 0) {
          const remainingById = new Map(remaining.map((row) => [row.id, row]));
          const pool = session.sampleIds.flatMap((id) => {
            const row = remainingById.get(id);
            return row ? [row] : [];
          });
          if (pool.length === 0) {
            // Every sampled Document left the waiting set while unsampled Documents still wait:
            // advance past the sample round so `list_sorting` never returns an empty page.
            session.propagated = true;
          } else {
            session.roundKind = "sample";
            const batch = buildBatch(
              pool,
              after,
              totalWaiting,
              folderChoices(scope, false),
              choices(scope),
              true,
              session.sampleIds,
              SORTING_MOST,
              MIN_EXCERPT_TOKENS,
              {},
              bound,
            );
            if (after === "") session.servedVersions.clear();
            for (const doc of batch.documents) session.servedVersions.set(doc.id, doc.version);
            if (batch.next === null) session.servedAllSample = true;
            return batch;
          }
        }

        const freshUnfiled = remaining.filter((row) => !wasOmitted(session, row.id, row.version));
        const unfiledSource =
          freshUnfiled.length > 0 ? freshUnfiled : copiedPending.length === 0 ? remaining : [];

        if (unfiledSource.length > 0) {
          const sourceById = new Map(unfiledSource.map((row) => [row.id, row]));
          if (after === "" || !session.roundPool || session.roundKind !== "unfiled") {
            const ordered = [...unfiledSource].sort((a, b) => {
              const cA = session?.clustering.assignment[session.indexById.get(a.id) ?? -1] ?? 0;
              const cB = session?.clustering.assignment[session.indexById.get(b.id) ?? -1] ?? 0;
              return cA !== cB ? cA - cB : a.id.localeCompare(b.id);
            });
            session.roundPool = ordered.slice(0, SORTING_MOST).map((row) => row.id);
            session.roundKind = "unfiled";
          }
          const order = session.roundPool;
          const pool = order.flatMap((id) => {
            const row = sourceById.get(id);
            return row ? [row] : [];
          });
          const batch = buildBatch(
            pool,
            after,
            totalWaiting,
            folderChoices(scope, true),
            choices(scope),
            true,
            order,
            SORTING_MOST,
            MIN_EXCERPT_TOKENS,
            {},
            bound,
          );
          if (after === "") session.servedVersions.clear();
          for (const doc of batch.documents) session.servedVersions.set(doc.id, doc.version);
          return batch;
        }

        // All fresh unfiled Documents have been seen: serve copied rows in compact batches so the
        // model assigns their kind Tags without re-classifying Folders.
        const copiedById = new Map(copiedPending.map((row) => [row.id, row]));
        if (after === "" || !session.roundPool || session.roundKind !== "tags") {
          const ordered = [...copiedPending].sort((a, b) => {
            const fA = a.suggestedFolderId ?? "";
            const fB = b.suggestedFolderId ?? "";
            return fA !== fB ? fA.localeCompare(fB) : a.id.localeCompare(b.id);
          });
          session.roundPool = ordered.slice(0, TAG_BATCH_MOST).map((row) => row.id);
          session.roundKind = "tags";
        }
        const order = session.roundPool;
        const pool = order.flatMap((id) => {
          const row = copiedById.get(id);
          return row ? [row] : [];
        });
        const batch = buildBatch(
          pool,
          after,
          copiedPending.length,
          [],
          choices(scope),
          true,
          order,
          TAG_BATCH_MOST,
          MIN_TAG_EXCERPT_TOKENS,
          { tagsOnly: true, note: say("agents.sorting.tagsOnlyNote") },
          bound,
        );
        if (after === "") session.servedVersions.clear();
        for (const doc of batch.documents) session.servedVersions.set(doc.id, doc.version);
        return batch;
      }

      return buildBatch(
        all,
        after,
        all.length,
        folderChoices(scope, false),
        choices(scope),
        false,
        undefined,
        SORTING_MOST,
        MIN_EXCERPT_TOKENS,
        {},
        bound,
      );
    },

    /** What it took, and the Documents of the proposals it took. */
    submit(
      scope: Scope,
      agent: string,
      sent: SortingProposal[],
    ): { taken: SortingTaken; documentIds: string[] } {
      if (!Array.isArray(sent) || !sent.length) throw refuse();
      const active = sessions.get(scopeKeyOf(scope)) ?? null;
      const isTagBatch = active !== null && active.roundKind === "tags";
      const maxBatch = isTagBatch ? TAG_BATCH_MOST : SORTING_MOST;
      // Past what one call takes, the rest is never refused: the agent is told to send it again
      // (#3626).
      const proposals = sent.slice(0, maxBatch);
      const left = sent.length - proposals.length;
      const refuseItem = (id: string, field: string) =>
        active
          ? new AgentRefusedError(
              "invalid",
              say("agents.sorting.invalidItem", { id: id || "?", field }),
            )
          : refuse();
      const allowed = new Set(scope.documents);
      const ids = proposals.map((p) => p?.documentId);
      const seenIds = new Set<string>();
      for (const id of ids) {
        if (typeof id !== "string" || seenIds.has(id) || !allowed.has(id)) {
          throw refuseItem(String(id ?? ""), "documentId");
        }
        seenIds.add(id);
      }
      const docs = new Map(waiting(ids, "", ids.length).map((doc) => [doc.id, doc]));
      const copiedIds = active
        ? ids.filter((id) => !docs.has(id) && active.needsKindTags.has(id))
        : [];
      const copiedDocs = new Map(copiedWaiting(copiedIds).map((doc) => [doc.id, doc]));
      const tags = new Set(choices(scope).map((tag) => tag.id));
      const liveFolders = new Set(scope.folders.map((folder) => folder.id));
      const offeredById = new Map(scopedOfferedFolders(scope).map((folder) => [folder.id, folder]));

      const sampleUpdates: [string, { placement: SamplePlacement | null; version: string }][] = [];
      const rows: OrganizeReviewProposal[] = [];
      const tagOnlyRows: TagsProposal[] = [];
      const handledCopiedIds: string[] = [];
      let acceptedCopiedNoTags = 0;

      for (const p of proposals) {
        const normalDoc = docs.get(p.documentId);
        const copiedDoc = normalDoc ? undefined : copiedDocs.get(p.documentId);
        const doc = normalDoc ?? copiedDoc;
        const offered = p.folderId !== undefined ? offeredById.get(p.folderId) : undefined;
        const preserveSuggestedFolder = copiedDoc !== undefined && active?.roundKind === "tags";
        if (!doc) throw refuseItem(p.documentId, "documentId");
        if (p.version !== doc.version) throw refuseItem(p.documentId, "version");
        if (
          !preserveSuggestedFolder &&
          p.folderId !== undefined &&
          !liveFolders.has(p.folderId) &&
          !offered &&
          !(copiedDoc && p.folderId === copiedDoc.suggestedFolderId)
        )
          throw refuseItem(p.documentId, "folderId");
        if (p.folderId !== undefined && p.newFolder !== undefined)
          throw refuseItem(p.documentId, "folderId");
        if (
          p.tagIds !== undefined &&
          (!Array.isArray(p.tagIds) ||
            p.tagIds.length > MAX_TAGS ||
            !p.tagIds.every((id) => tags.has(id)))
        )
          throw refuseItem(p.documentId, "tagIds");
        if (p.newTags !== undefined && (!Array.isArray(p.newTags) || p.newTags.length > MAX_TAGS))
          throw refuseItem(p.documentId, "newTags");

        const resolvedTags = [
          ...[...new Set(p.tagIds)].map((tagId) => {
            const kind = kindOfId(tagId);
            return kind ? { kind } : { tagId };
          }),
          ...(p.newTags ?? []).map((name) => ({ name, description: "" })),
        ];

        if (copiedDoc) {
          handledCopiedIds.push(doc.id);
          const keptSuggestedFolder =
            preserveSuggestedFolder ||
            (p.newFolder === undefined &&
              (p.folderId === undefined || p.folderId === copiedDoc.suggestedFolderId));
          if (keptSuggestedFolder) {
            if (resolvedTags.length > 0 && options?.proposeTags) {
              tagOnlyRows.push({
                documentId: doc.id,
                contentHash: doc.content_hash,
                tags: resolvedTags,
              });
            } else {
              acceptedCopiedNoTags++;
            }
            continue;
          }
        }

        const placement: OrganizeReviewProposal["placement"] = offered
          ? {
              kind: "newFolder",
              name: offered.name,
              description: offered.description,
              parentId: offered.parentId,
            }
          : p.folderId
            ? { kind: "folder", folderId: p.folderId }
            : p.newFolder !== undefined
              ? { kind: "newFolder", name: p.newFolder, description: "", parentId: doc.folderId }
              : { kind: "unchanged" };

        if (
          active &&
          !active.propagated &&
          active.sampleSet.has(doc.id) &&
          active.versions.get(doc.id) === doc.version
        ) {
          sampleUpdates.push([
            doc.id,
            {
              version: doc.version,
              placement:
                placement.kind === "folder"
                  ? { kind: "folder", folderId: placement.folderId }
                  : placement.kind === "newFolder"
                    ? {
                        kind: "newFolder",
                        name: placement.name,
                        description: placement.description,
                        parentId: placement.parentId ?? null,
                      }
                    : null,
            },
          ]);
        }

        if (placement.kind === "unchanged" && resolvedTags.length === 0) {
          if (active) {
            rows.push({
              documentId: doc.id,
              contentHash: doc.content_hash,
              placement: { kind: "leftOut", leftOut: { reason: "doesntFit" } },
              tags: [],
            });
          }
          continue;
        }
        rows.push({
          documentId: doc.id,
          contentHash: doc.content_hash,
          placement,
          tags: resolvedTags,
        });
      }

      let written = acceptedCopiedNoTags;
      if (rows.length > 0) {
        try {
          written += propose({ origin: "agent", agent }, rows);
        } catch (error) {
          // A name the Library can't take, in the words the User's own form gives.
          if (error instanceof InvalidInputError && error.wording)
            throw new AgentRefusedError("invalid", say(error.wording.key, error.wording.values));
          throw error;
        }
      }
      if (tagOnlyRows.length > 0 && options?.proposeTags) {
        try {
          written += options.proposeTags({ origin: "agent", agent }, tagOnlyRows);
        } catch (error) {
          if (error instanceof InvalidInputError && error.wording)
            throw new AgentRefusedError("invalid", say(error.wording.key, error.wording.values));
          throw error;
        }
      }

      if (active) {
        active.submittedInRound = true;
        for (const id of handledCopiedIds) {
          active.needsKindTags.delete(id);
          active.omittedCount.delete(id);
        }
        for (const [docId, decision] of sampleUpdates) active.sampleDecisions.set(docId, decision);
        if (
          !active.propagated &&
          left === 0 &&
          active.servedAllSample &&
          active.sampleDecisions.size >= Math.ceil(active.sampleIds.length * 0.5)
        ) {
          const waitingNow = allWaiting(scope.documents);
          try {
            written += propagateFromSample(active, waitingNow, liveFolders);
          } catch (error) {
            console.error("Couldn't propagate agent sorting sample.", error);
          }
          active.propagated = true;
        }
      }

      let leftMessage: string | undefined;
      if (left > 0) {
        leftMessage = say(left === 1 ? "agents.sorting.left.one" : "agents.sorting.left.other", {
          count: left,
          total: sent.length,
        });
      } else if (active) {
        const unfiledAfter = allWaiting(scope.documents).filter(
          (row) => !isSkipped(active, row.id, row.version),
        );
        const freshAfter = unfiledAfter.filter(
          (row) =>
            !wasOmitted(active, row.id, row.version) &&
            !(active.roundKind === "unfiled" && active.servedVersions.get(row.id) === row.version),
        );
        const copiedAfter = active.propagated ? pendingCopiedTags(scope, active) : [];
        if (freshAfter.length > 0) {
          if (copiedAfter.length > 0) {
            leftMessage = say(
              freshAfter.length === 1
                ? "agents.sorting.moreWaitingWithTags.one"
                : "agents.sorting.moreWaitingWithTags.other",
              { count: freshAfter.length, tags: copiedAfter.length },
            );
          } else {
            leftMessage = say(
              freshAfter.length === 1
                ? "agents.sorting.moreWaiting.one"
                : "agents.sorting.moreWaiting.other",
              { count: freshAfter.length },
            );
          }
        } else if (copiedAfter.length > 0) {
          leftMessage = say(
            copiedAfter.length === 1
              ? "agents.sorting.moreTags.one"
              : "agents.sorting.moreTags.other",
            { count: copiedAfter.length },
          );
        } else if (unfiledAfter.length > 0) {
          leftMessage = say(
            unfiledAfter.length === 1
              ? "agents.sorting.moreWaiting.one"
              : "agents.sorting.moreWaiting.other",
            { count: unfiledAfter.length },
          );
        }
      }

      return {
        taken: {
          waiting: written,
          ...(leftMessage && { left: leftMessage }),
        },
        documentIds: ids,
      };
    },
  };
}

export type AgentSorting = ReturnType<typeof createAgentSorting>;
