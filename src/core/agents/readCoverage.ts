/**
 * True per-run Document reading coverage and persistence helpers for Note conversations (#3977):
 * tracks every Passage, deck slide, and `run_analysis` workbook/CSV sheet delivered to the AI
 * during one run, resolves full vs partial vs searched vs untouched against live reachable
 * Documents (excluding unreadable ones from `total` and tracking out-of-set reads separately),
 * and serializes run steps and reading counts cleanly for local SQLite storage.
 */

import {
  AGENT_TOOLS,
  type AgentHandedFileInfo,
  type AgentToolName,
  NOTE_WRITE_PROBLEMS,
  type NoteAction,
  type NoteAnswered,
  type NoteReadBatch,
  type NoteReadDocument,
  type NoteStep,
  type NoteTurnReading,
  type NoteUnreadableDocument,
} from "../api";
import { isRecord } from "../errors";

/** One delivered span of a Passage (or slide) from a completed read Tool call. */
export interface RunCallReadPart {
  /** Zero-based Passage position (or slide index `slideNumber - 1` for `read_deck`). */
  position: number;
  start: number;
  end: number;
  requiredStart: number;
  requiredEnd: number;
}

/** Workbook or CSV sheet coverage delivered by one `run_analysis` table input. */
export interface RunCallCodeSheets {
  /** Sheet name (`""` for CSV / single unnamed sheet). */
  sheet: string;
  /** All non-empty visible sheet names of the workbook (`[""]` for CSV). */
  requiredSheets: readonly string[];
  /** True only when the whole sheet ran cleanly without range bounds, cut rows, unread sheets, or unknown unread parts. */
  wholeSheet: boolean;
}

/** Exact Document coverage delivered by one completed read or analysis Tool call (#3977). */
export interface RunCallRead {
  documentId: string;
  contentHash: string;
  /** Total live Passages (or total slides for a deck) at the time of delivery; 0 for code-only reads. */
  totalParts: number;
  /** True when this single call delivered the entire Document text/slides without truncation. */
  whole?: boolean;
  parts?: readonly RunCallReadPart[];
  /** Present when coverage came from `run_analysis` code rather than text Passages or deck slides. */
  via?: "code";
  /** Present for spreadsheet/CSV inputs read by `run_analysis`. */
  codeSheets?: RunCallCodeSheets;
  /** Present for non-workbook tables (PDF/Word/deck) read by `run_analysis` — always partial by code alone. */
  codePartialOnly?: boolean;
  /** True when the Document had undecoded/unread parts (`notRead`) or the Tool result was clipped before reaching the AI. */
  incomplete?: boolean;
}

/** Structured Folder or Document list declared by the AI through a Tool call, confirmed by code. */
export interface RunCallDeclaredScope {
  folderIds?: readonly string[];
  documentIds?: readonly string[];
}

/**
 * One Document version read during a turn, kept for resumed-conversation awareness.
 * Full reads omit `partialSheets`; partial multi-sheet code reads carry `partialSheets` and
 * `requiredSheets` so a later uncompacted turn reading the remaining sheets can complete the workbook.
 */
export interface ReadVersion {
  documentId: string;
  contentHash: string;
  via?: "code";
  partialSheets?: readonly string[];
  requiredSheets?: readonly string[];
}

/** Live metadata for one reachable, readable Document at run end. */
export interface LiveDocumentInfo {
  id: string;
  name: string;
  contentHash: string;
}

/** Live reachability split into readable Documents (counted in N) and unreadable ones (excluded from N). */
export interface LiveDocumentLookup {
  readable: Map<string, LiveDocumentInfo>;
  unreadable: Map<string, NoteUnreadableDocument>;
}

/** Prior uncompacted session reading state loaded from earlier turns of the same conversation. */
export interface EarlierReadingState {
  full: ReadonlyMap<string, { contentHash: string; via?: "code" }>;
  codeSheets: ReadonlyMap<
    string,
    { contentHash: string; sheets: ReadonlySet<string>; required: ReadonlySet<string> }
  >;
}

export { hasUnreadDocuments, shouldShowReadingLine } from "../../shared/readingCoverage";

interface Span {
  start: number;
  end: number;
}

interface PartCoverage {
  requiredStart: number;
  requiredEnd: number;
  spans: Span[];
}

interface DocumentCoverage {
  contentHash: string;
  totalParts: number;
  whole: boolean;
  textForcedPartial: boolean;
  textTouched: boolean;
  parts: Map<number, PartCoverage>;
  codeTouched: boolean;
  codeWholeSheets: Set<string>;
  codeRequiredSheets: Set<string>;
}

function addSpan(spans: Span[], next: Span): void {
  if (next.end < next.start) return;
  spans.push({ start: next.start, end: next.end });
  spans.sort((a, b) => a.start - b.start || a.end - b.end);
  let write = 0;
  for (let i = 1; i < spans.length; i += 1) {
    const prev = spans[write];
    const curr = spans[i];
    if (!prev || !curr) continue;
    if (curr.start <= prev.end) {
      prev.end = Math.max(prev.end, curr.end);
    } else {
      write += 1;
      spans[write] = curr;
    }
  }
  spans.length = write + 1;
}

function partFullyCovered(part: PartCoverage | undefined): boolean {
  if (!part) return false;
  if (part.requiredEnd <= part.requiredStart) return part.spans.length > 0;
  let reached = part.requiredStart;
  for (const span of part.spans) {
    if (span.end <= reached) continue;
    if (span.start > reached) return false;
    reached = Math.max(reached, span.end);
    if (reached >= part.requiredEnd) return true;
  }
  return reached >= part.requiredEnd;
}

function documentTextFullyRead(entry: DocumentCoverage): boolean {
  if (entry.textForcedPartial) return false;
  if (entry.whole && entry.totalParts > 0) return true;
  if (!entry.textTouched || entry.totalParts <= 0) return false;
  if (entry.parts.size < entry.totalParts) return false;
  for (let pos = 0; pos < entry.totalParts; pos += 1) {
    if (!partFullyCovered(entry.parts.get(pos))) return false;
  }
  return true;
}

function documentCodeFullyRead(
  entry: DocumentCoverage,
  earlierSheets?: {
    contentHash: string;
    sheets: ReadonlySet<string>;
    required: ReadonlySet<string>;
  },
): boolean {
  const required =
    entry.codeRequiredSheets.size > 0
      ? entry.codeRequiredSheets
      : earlierSheets?.contentHash === entry.contentHash
        ? earlierSheets.required
        : null;
  if (!required || required.size === 0) return false;
  const covered = new Set<string>(entry.codeWholeSheets);
  if (earlierSheets && earlierSheets.contentHash === entry.contentHash) {
    for (const sheet of earlierSheets.sheets) covered.add(sheet);
  }
  for (const sheet of required) {
    if (!covered.has(sheet)) return false;
  }
  return true;
}

const STATE_ORDER: Record<NoteReadDocument["state"], number> = {
  untouched: 0,
  searched: 1,
  partial: 2,
  read: 3,
  earlier: 4,
};

export interface FinalizeReadingInput {
  /** Live Document ids of the app-known asked-about set (explicit selection or Note's Folder), or null when none. */
  appScope: readonly string[] | null;
  /** True when `appScope` came from an explicit request or saved Note selection rather than a default Folder. */
  explicitAppScope?: boolean;
  /** Resolves reachable Document ids (readable and unreadable) inside the given Folder ids. */
  resolveFolderDocuments(folderIds: readonly string[]): readonly string[];
  /** Splits candidate Document ids into live reachable readable (counted in N) and unreadable (excluded from N). */
  liveDocuments(documentIds: readonly string[]): LiveDocumentLookup;
  /** Documents read (full or partial code sheets) in earlier uncompacted turns of this conversation. */
  earlier?: EarlierReadingState;
  /** True when the turn wrote or is writing a Note, so a known bounded scope reports even if no Document Tool ran. */
  wroteNote?: boolean;
}

const EMPTY_EARLIER: EarlierReadingState = {
  full: new Map(),
  codeSheets: new Map(),
};

/** Builds an `EarlierReadingState` from prior uncompacted turns' persisted `read_versions`. */
export function earlierReadingFrom(
  versionsByTurn: readonly (readonly ReadVersion[])[],
): EarlierReadingState {
  const full = new Map<string, { contentHash: string; via?: "code" }>();
  const codeSheets = new Map<
    string,
    { contentHash: string; sheets: Set<string>; required: Set<string> }
  >();
  for (const versions of versionsByTurn) {
    for (const item of versions) {
      if (!item.partialSheets || item.partialSheets.length === 0) {
        full.set(item.documentId, {
          contentHash: item.contentHash,
          ...(item.via && { via: item.via }),
        });
        codeSheets.delete(item.documentId);
        continue;
      }
      const existing = codeSheets.get(item.documentId);
      if (!existing || existing.contentHash !== item.contentHash) {
        codeSheets.set(item.documentId, {
          contentHash: item.contentHash,
          sheets: new Set(item.partialSheets),
          required: new Set(item.requiredSheets ?? []),
        });
      } else {
        for (const sheet of item.partialSheets) existing.sheets.add(sheet);
        for (const req of item.requiredSheets ?? []) existing.required.add(req);
      }
    }
  }
  return { full, codeSheets };
}

/** Tracks exact per-Document coverage for one Note-conversation turn. */
export function createRunReadTracker() {
  const coverage = new Map<string, DocumentCoverage>();
  const searched = new Set<string>();
  const declaredDocuments = new Set<string>();
  const declaredFolders = new Set<string>();
  let touchedDocumentTool = false;
  let listedDocuments = false;
  let touchedOtherNote = false;
  let searchedSet = false;

  const recordRead = (read: RunCallRead): void => {
    if (!read.documentId) return;
    touchedDocumentTool = true;
    let entry = coverage.get(read.documentId);
    if (!entry || entry.contentHash !== read.contentHash) {
      entry = {
        contentHash: read.contentHash,
        totalParts: read.totalParts,
        whole: false,
        textForcedPartial: false,
        textTouched: false,
        parts: new Map(),
        codeTouched: false,
        codeWholeSheets: new Set(),
        codeRequiredSheets: new Set(),
      };
      coverage.set(read.documentId, entry);
    }
    if (read.via === "code") {
      entry.codeTouched = true;
      if (read.codeSheets) {
        if (read.codeSheets.requiredSheets.length > 0) {
          entry.codeRequiredSheets = new Set(read.codeSheets.requiredSheets);
        }
        if (read.codeSheets.wholeSheet && !read.incomplete) {
          entry.codeWholeSheets.add(read.codeSheets.sheet);
        }
      }
      return;
    }
    entry.textTouched = true;
    if (read.incomplete) {
      entry.textForcedPartial = true;
    }
    entry.totalParts = Math.max(entry.totalParts, read.totalParts);
    if (read.whole && read.totalParts > 0 && !read.incomplete) {
      entry.whole = true;
    }
    for (const part of read.parts ?? []) {
      if (part.position < 0) continue;
      let existing = entry.parts.get(part.position);
      if (!existing) {
        existing = {
          requiredStart: part.requiredStart,
          requiredEnd: part.requiredEnd,
          spans: [],
        };
        entry.parts.set(part.position, existing);
      } else {
        existing.requiredStart = Math.min(existing.requiredStart, part.requiredStart);
        existing.requiredEnd = Math.max(existing.requiredEnd, part.requiredEnd);
      }
      addSpan(existing.spans, { start: part.start, end: part.end });
    }
  };

  const recordSearchCall = (documentIds: readonly string[]): void => {
    touchedDocumentTool = true;
    searchedSet = true;
    for (const id of documentIds) {
      if (id) searched.add(id);
    }
  };

  const recordDeclared = (declared: RunCallDeclaredScope): void => {
    for (const id of declared.documentIds ?? []) {
      if (id) declaredDocuments.add(id);
    }
    for (const id of declared.folderIds ?? []) {
      if (id) declaredFolders.add(id);
    }
  };

  const recordDocumentTool = (): void => {
    touchedDocumentTool = true;
  };

  const recordListedDocuments = (): void => {
    listedDocuments = true;
  };

  const recordNoteTool = (otherNoteOrCanvas: boolean): void => {
    if (otherNoteOrCanvas) touchedOtherNote = true;
  };

  /** Resets in-turn Document coverage when context compaction fires mid-turn. */
  const resetOnCompaction = (): void => {
    coverage.clear();
  };

  /** Downgrades Documents read so far in this turn to partial after the runner truncated a Tool result. */
  const markOutputTruncated = (): void => {
    for (const entry of coverage.values()) {
      entry.whole = false;
      entry.parts.clear();
      entry.codeWholeSheets.clear();
    }
  };

  const finalize = (
    input: FinalizeReadingInput,
  ): { reading: NoteTurnReading | null; readVersions: ReadVersion[] } => {
    const earlier = input.earlier ?? EMPTY_EARLIER;
    const touchedDocs =
      touchedDocumentTool ||
      (listedDocuments && !touchedOtherNote) ||
      coverage.size > 0 ||
      searched.size > 0 ||
      searchedSet;

    const candidateApp = input.appScope ? [...new Set(input.appScope.filter(Boolean))] : null;
    const candidateDeclaredUnion =
      candidateApp === null && (declaredDocuments.size > 0 || declaredFolders.size > 0)
        ? [
            ...new Set([
              ...declaredDocuments,
              ...(declaredFolders.size > 0
                ? input.resolveFolderDocuments([...declaredFolders]).filter(Boolean)
                : []),
            ]),
          ]
        : null;

    const allIds = new Set<string>([
      ...(candidateApp ?? []),
      ...(candidateDeclaredUnion ?? []),
      ...coverage.keys(),
      ...searched,
      ...earlier.full.keys(),
      ...earlier.codeSheets.keys(),
    ]);
    const lookup: LiveDocumentLookup =
      allIds.size > 0
        ? input.liveDocuments([...allIds])
        : { readable: new Map(), unreadable: new Map() };
    const { readable, unreadable } = lookup;

    const readVersions: ReadVersion[] = [];
    for (const [documentId, entry] of coverage) {
      const live = readable.get(documentId);
      if (!live || live.contentHash !== entry.contentHash) continue;
      if (documentTextFullyRead(entry)) {
        readVersions.push({ documentId, contentHash: entry.contentHash });
      } else if (documentCodeFullyRead(entry, earlier.codeSheets.get(documentId))) {
        readVersions.push({ documentId, contentHash: entry.contentHash, via: "code" });
      } else if (entry.codeWholeSheets.size > 0 && entry.codeRequiredSheets.size > 0) {
        readVersions.push({
          documentId,
          contentHash: entry.contentHash,
          via: "code",
          partialSheets: [...entry.codeWholeSheets],
          requiredSheets: [...entry.codeRequiredSheets],
        });
      }
    }

    const earlierFullOf = (id: string, live: LiveDocumentInfo) => {
      const prev = earlier.full.get(id);
      return prev && prev.contentHash === live.contentHash ? prev : null;
    };

    const earlierPartialCodeOf = (id: string, live: LiveDocumentInfo) => {
      const prev = earlier.codeSheets.get(id);
      return prev && prev.contentHash === live.contentHash && prev.sheets.size > 0 ? prev : null;
    };

    const classify = (
      id: string,
      live: LiveDocumentInfo,
    ): Omit<NoteReadDocument, "documentId" | "name"> => {
      const entry = coverage.get(id);
      if (entry && entry.contentHash === live.contentHash) {
        if (documentTextFullyRead(entry)) return { state: "read" };
        if (documentCodeFullyRead(entry, earlier.codeSheets.get(id))) {
          return { state: "read", via: "code" };
        }
      }
      const prevFull = earlierFullOf(id, live);
      if (prevFull) {
        return { state: "earlier", ...(prevFull.via && { via: prevFull.via }) };
      }
      if (entry && entry.contentHash === live.contentHash) {
        return {
          state: "partial",
          ...(!entry.textTouched && entry.codeTouched && { via: "code" as const }),
        };
      }
      if (earlierPartialCodeOf(id, live)) {
        return { state: "partial", via: "code" };
      }
      if (searched.has(id)) return { state: "searched" };
      return { state: "untouched" };
    };

    const build = (
      kind: NoteTurnReading["kind"],
      ids: readonly string[],
      unreadableList: NoteUnreadableDocument[],
    ): NoteTurnReading => {
      const inSet = new Set(ids);
      const documents: NoteReadDocument[] = [];
      let readThisTurn = 0;
      let readEarlier = 0;
      let partial = 0;
      let searchedCount = 0;
      let untouched = 0;
      for (const id of ids) {
        const live = readable.get(id);
        if (!live) continue;
        const { state, via } = classify(id, live);
        documents.push({ documentId: id, name: live.name, state, ...(via && { via }) });
        if (state === "read") readThisTurn += 1;
        else if (state === "earlier") readEarlier += 1;
        else if (state === "partial") partial += 1;
        else if (state === "searched") searchedCount += 1;
        else untouched += 1;
      }
      documents.sort(
        (a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state] || a.name.localeCompare(b.name),
      );
      const alsoRead: NoteReadDocument[] = [];
      if (kind !== "open") {
        for (const id of coverage.keys()) {
          if (inSet.has(id)) continue;
          const live = readable.get(id);
          if (!live) continue;
          const { state, via } = classify(id, live);
          if (state === "read" || state === "partial") {
            alsoRead.push({ documentId: id, name: live.name, state, ...(via && { via }) });
          }
        }
        alsoRead.sort(
          (a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state] || a.name.localeCompare(b.name),
        );
      }
      return {
        kind,
        total: kind === "open" ? null : documents.length,
        read: readThisTurn + readEarlier,
        readThisTurn,
        readEarlier,
        partial,
        searched: searchedCount,
        untouched: kind === "open" ? 0 : untouched,
        searchedSet,
        documents,
        ...(alsoRead.length > 0 && { alsoRead }),
        ...(unreadableList.length > 0 && { unreadable: unreadableList }),
      };
    };

    const resolveBounded = (
      kind: "scope" | "declared",
      candidates: readonly string[],
    ): { reading: NoteTurnReading | null; readVersions: ReadVersion[] } | null => {
      const liveSet = candidates.filter((id) => readable.has(id));
      const unreadableList = candidates
        .flatMap((id) => {
          const item = unreadable.get(id);
          return item ? [item] : [];
        })
        .sort((a, b) => a.name.localeCompare(b.name));
      if (liveSet.length === 0 && unreadableList.length === 0) return null;
      return { reading: build(kind, liveSet, unreadableList), readVersions };
    };

    if (!touchedDocs) {
      if (input.explicitAppScope && candidateApp !== null) {
        const bounded = resolveBounded("scope", candidateApp);
        if (bounded) return bounded;
      }
      if (!input.wroteNote) {
        return { reading: null, readVersions };
      }
      if (candidateApp !== null) {
        const bounded = resolveBounded("scope", candidateApp);
        if (bounded) return bounded;
      }
      if (candidateDeclaredUnion !== null) {
        const bounded = resolveBounded("declared", candidateDeclaredUnion);
        if (bounded) return bounded;
      }
      return { reading: null, readVersions };
    }

    if (candidateApp !== null) {
      const bounded = resolveBounded("scope", candidateApp);
      if (bounded) return bounded;
    }

    if (candidateDeclaredUnion !== null) {
      const bounded = resolveBounded("declared", candidateDeclaredUnion);
      if (bounded) return bounded;
    }

    const openIds = [...new Set([...coverage.keys(), ...searched])].filter((id) =>
      readable.has(id),
    );
    if (openIds.length === 0 && !searchedSet) {
      return { reading: null, readVersions };
    }
    return { reading: build("open", openIds, []), readVersions };
  };

  return {
    recordRead,
    recordSearchCall,
    recordDeclared,
    recordDocumentTool,
    recordListedDocuments,
    recordNoteTool,
    resetOnCompaction,
    markOutputTruncated,
    finalize,
  };
}

export type RunReadTracker = ReturnType<typeof createRunReadTracker>;

const KNOWN_TOOLS = new Set<string>(AGENT_TOOLS);
const OWN_ANSWERED = new Set<string>([
  "deny",
  "once",
  "suggested",
  "request",
  "stopped",
  "closed",
  "refused",
]);
const ACTION_KINDS = new Set<string>([
  "command",
  "write",
  "change",
  "read",
  "web",
  "search",
  "tool",
  "skill",
  "other",
]);
const ACTION_SIZE_KINDS = new Set<string>([
  "new",
  "whole",
  "changes",
  "everywhere",
  "cellNew",
  "cellWhole",
  "cellGone",
]);
const READING_KINDS = new Set<string>(["scope", "declared", "open"]);
const READ_STATES = new Set<string>(["read", "earlier", "partial", "searched", "untouched"]);
const UNREADABLE_REASONS = new Set<string>(["processing", "failed", "no-text"]);
const HANDED_KINDS = new Set<string>(["docx", "pptx", "xlsx", "pdf", "csv", "md", "txt"]);
const HANDED_STATUSES = new Set<string>(["checked", "running", "not-checked"]);

function parseReadBatch(raw: unknown): NoteReadBatch | undefined {
  if (!isRecord(raw) || !Array.isArray(raw.names) || typeof raw.total !== "number") {
    return undefined;
  }
  const names = raw.names.filter((each): each is string => typeof each === "string");
  return {
    names,
    total: raw.total,
    ...(typeof raw.folderId === "string" && { folderId: raw.folderId }),
    ...(typeof raw.folder === "string" && { folder: raw.folder }),
  };
}

function parseActionSize(raw: unknown): NoteAction["size"] | undefined {
  if (
    !isRecord(raw) ||
    typeof raw.kind !== "string" ||
    !ACTION_SIZE_KINDS.has(raw.kind) ||
    typeof raw.count !== "number"
  ) {
    return undefined;
  }
  return {
    kind: raw.kind as NonNullable<NoteAction["size"]>["kind"],
    count: raw.count,
  };
}

function parseHandedFile(raw: unknown): AgentHandedFileInfo | undefined {
  if (
    !isRecord(raw) ||
    typeof raw.fileId !== "string" ||
    (raw.documentId !== null && typeof raw.documentId !== "string") ||
    (raw.mindId !== null && typeof raw.mindId !== "string") ||
    typeof raw.kind !== "string" ||
    !HANDED_KINDS.has(raw.kind) ||
    typeof raw.title !== "string" ||
    typeof raw.version !== "number" ||
    typeof raw.status !== "string" ||
    !HANDED_STATUSES.has(raw.status) ||
    (raw.why !== null && typeof raw.why !== "string")
  ) {
    return undefined;
  }
  return {
    fileId: raw.fileId,
    documentId: raw.documentId,
    mindId: raw.mindId,
    kind: raw.kind as AgentHandedFileInfo["kind"],
    title: raw.title,
    version: raw.version,
    status: raw.status as AgentHandedFileInfo["status"],
    why: raw.why,
  };
}

/**
 * Reduces steps to an explicit display-field allowlist before persisting `own_ai_turns.steps`:
 * drops transient `said` text, file paths, write bodies, command values/descriptions, and raw Tool inputs.
 */
export function persistedStepsOf(steps: readonly NoteStep[]): NoteStep[] {
  const out: NoteStep[] = [];
  for (const step of steps) {
    if (step.kind === "said" || step.kind === "reasoning") continue;
    // A program's own step that Stop cut off may have done its work, so it stays; one known only by
    // a title may never have run.
    if (step.stopped && (step.kind === "call" || step.action.kind === "other")) continue;
    if (step.kind === "own") {
      const size = parseActionSize(step.action.size);
      const by = step.by !== undefined && OWN_ANSWERED.has(step.by) ? step.by : undefined;
      out.push({
        kind: "own",
        action: {
          kind: step.action.kind,
          value: "",
          ...(size !== undefined && { size }),
        },
        ...(by !== undefined && { by }),
        ...(step.failed === true && { failed: true as const }),
      });
      continue;
    }
    const readBatch = parseReadBatch(step.readBatch);
    const handed = parseHandedFile(step.handed);
    const documentIds = step.documentIds?.filter((id) => typeof id === "string");
    out.push({
      kind: "call",
      tool: step.tool,
      summary: step.summary,
      ...(readBatch && { readBatch }),
      ...(typeof step.documentId === "string" && { documentId: step.documentId }),
      ...(documentIds && documentIds.length > 0 && { documentIds }),
      ...(typeof step.part === "number" && { part: step.part }),
      ...(typeof step.mindId === "string" && { mindId: step.mindId }),
      ...(typeof step.waiting === "number" && { waiting: step.waiting }),
      ...(typeof step.done === "boolean" && { done: step.done }),
      ...(step.writeProblem && { writeProblem: step.writeProblem }),
      ...(handed && { handed }),
    });
  }
  return out;
}

/** Parses a persisted `own_ai_turns.steps` JSON array back into `NoteStep[]`. */
export function parseTurnSteps(raw: string | null | undefined): NoteStep[] {
  if (!raw || raw === "[]") return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: NoteStep[] = [];
    for (const each of parsed) {
      if (!isRecord(each) || typeof each.kind !== "string") continue;
      if (
        each.kind === "own" &&
        isRecord(each.action) &&
        typeof each.action.kind === "string" &&
        ACTION_KINDS.has(each.action.kind)
      ) {
        const actionKind = each.action.kind as NoteAction["kind"];
        const size = parseActionSize(each.action.size);
        const by =
          typeof each.by === "string" && OWN_ANSWERED.has(each.by)
            ? (each.by as NoteAnswered)
            : undefined;
        out.push({
          kind: "own",
          action: {
            kind: actionKind,
            value: "",
            ...(size !== undefined && { size }),
          },
          ...(by !== undefined && { by }),
          ...(each.failed === true && { failed: true as const }),
        });
      } else if (
        each.kind === "call" &&
        typeof each.tool === "string" &&
        KNOWN_TOOLS.has(each.tool) &&
        typeof each.summary === "string"
      ) {
        const readBatch = parseReadBatch(each.readBatch);
        const handed = parseHandedFile(each.handed);
        const writeProblem = NOTE_WRITE_PROBLEMS.find((problem) => problem === each.writeProblem);
        const documentIds = Array.isArray(each.documentIds)
          ? each.documentIds.filter((id): id is string => typeof id === "string")
          : undefined;
        out.push({
          kind: "call",
          tool: each.tool as AgentToolName,
          summary: each.summary,
          ...(readBatch && { readBatch }),
          ...(typeof each.documentId === "string" && { documentId: each.documentId }),
          ...(documentIds && documentIds.length > 0 && { documentIds }),
          ...(typeof each.part === "number" && { part: each.part }),
          ...(typeof each.mindId === "string" && { mindId: each.mindId }),
          ...(typeof each.waiting === "number" && { waiting: each.waiting }),
          ...(typeof each.done === "boolean" && { done: each.done }),
          ...(writeProblem && { writeProblem }),
          ...(handed && { handed }),
        });
      }
    }
    return out;
  } catch {
    return [];
  }
}

function parseReadDocumentList(raw: unknown): NoteReadDocument[] {
  if (!Array.isArray(raw)) return [];
  const out: NoteReadDocument[] = [];
  for (const item of raw) {
    if (
      isRecord(item) &&
      typeof item.documentId === "string" &&
      typeof item.name === "string" &&
      typeof item.state === "string" &&
      READ_STATES.has(item.state)
    ) {
      out.push({
        documentId: item.documentId,
        name: item.name,
        state: item.state as NoteReadDocument["state"],
        ...(item.via === "code" && { via: "code" as const }),
      });
    }
  }
  return out;
}

function parseUnreadableList(raw: unknown): NoteUnreadableDocument[] {
  if (!Array.isArray(raw)) return [];
  const out: NoteUnreadableDocument[] = [];
  for (const item of raw) {
    if (
      isRecord(item) &&
      typeof item.documentId === "string" &&
      typeof item.name === "string" &&
      typeof item.reason === "string" &&
      UNREADABLE_REASONS.has(item.reason)
    ) {
      out.push({
        documentId: item.documentId,
        name: item.name,
        reason: item.reason as NoteUnreadableDocument["reason"],
      });
    }
  }
  return out;
}

export function parseTurnReading(raw: string | null | undefined): NoteTurnReading | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return null;
    if (typeof parsed.kind !== "string" || !READING_KINDS.has(parsed.kind)) return null;
    const total =
      parsed.total === null ? null : typeof parsed.total === "number" ? parsed.total : undefined;
    if (total === undefined) return null;
    if (
      typeof parsed.read !== "number" ||
      typeof parsed.partial !== "number" ||
      typeof parsed.searched !== "number" ||
      typeof parsed.untouched !== "number" ||
      !Array.isArray(parsed.documents)
    ) {
      return null;
    }
    const readThisTurn =
      typeof parsed.readThisTurn === "number" ? parsed.readThisTurn : parsed.read;
    const readEarlier =
      typeof parsed.readEarlier === "number"
        ? parsed.readEarlier
        : typeof parsed.earlier === "number"
          ? parsed.earlier
          : 0;
    const read =
      typeof parsed.readThisTurn === "number" && typeof parsed.readEarlier === "number"
        ? parsed.read
        : readThisTurn + readEarlier;
    const documents = parseReadDocumentList(parsed.documents);
    const alsoRead = parseReadDocumentList(parsed.alsoRead);
    const unreadable = parseUnreadableList(parsed.unreadable);
    const searchedSet =
      typeof parsed.searchedSet === "boolean" ? parsed.searchedSet : parsed.searched > 0;
    return {
      kind: parsed.kind as NoteTurnReading["kind"],
      total,
      read,
      readThisTurn,
      readEarlier,
      partial: parsed.partial,
      searched: parsed.searched,
      untouched: parsed.untouched,
      searchedSet,
      documents,
      ...(alsoRead.length > 0 && { alsoRead }),
      ...(unreadable.length > 0 && { unreadable }),
    };
  } catch {
    return null;
  }
}

export function parseReadVersions(raw: string | null | undefined): ReadVersion[] {
  if (!raw || raw === "[]") return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: ReadVersion[] = [];
    for (const item of parsed) {
      if (
        isRecord(item) &&
        typeof item.documentId === "string" &&
        typeof item.contentHash === "string"
      ) {
        const partialSheets = Array.isArray(item.partialSheets)
          ? item.partialSheets.filter((s): s is string => typeof s === "string")
          : undefined;
        const requiredSheets = Array.isArray(item.requiredSheets)
          ? item.requiredSheets.filter((s): s is string => typeof s === "string")
          : undefined;
        out.push({
          documentId: item.documentId,
          contentHash: item.contentHash,
          ...(item.via === "code" && { via: "code" as const }),
          ...(partialSheets && partialSheets.length > 0 && { partialSheets }),
          ...(requiredSheets && requiredSheets.length > 0 && { requiredSheets }),
        });
      }
    }
    return out;
  } catch {
    return [];
  }
}
