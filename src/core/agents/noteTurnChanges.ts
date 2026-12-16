import type { NoteChangeApplied, NoteTurnChange } from "../api";

export interface NoteChangesState {
  noteChanges: Map<string, TrackedNoteChange>;
  waitingRequests: ReadonlySet<string>;
}

interface AppliedChangeSlice {
  request: string;
  changed: number;
  added: number;
  removed: number;
  tablesAdded: number;
  tablesRemoved: number;
  filled: boolean;
}

interface TrackedNoteChange {
  mindId: string;
  title: string;
  created: boolean;
  waiting: number;
  requests: string[];
  blockIds: string[];
  applied: AppliedChangeSlice[];
  countedRequests: Set<string>;
}

export function recordNoteChange(
  of: NoteChangesState,
  input: {
    mindId: string;
    title?: string;
    created?: true;
    request?: string;
    waiting?: number;
    counts?: {
      changed: number;
      added: number;
      removed: number;
      tables: number;
      tablesRemoved: number;
    };
    filled?: true;
    blockIds?: readonly string[];
  },
): void {
  if (!input.mindId) return;
  let entry = of.noteChanges.get(input.mindId);
  if (!entry) {
    entry = {
      mindId: input.mindId,
      title: input.title ?? "",
      created: false,
      waiting: 0,
      requests: [],
      blockIds: [],
      applied: [],
      countedRequests: new Set(),
    };
    of.noteChanges.set(input.mindId, entry);
  }
  if (input.title) entry.title = input.title;
  if (input.created) entry.created = true;
  if (input.request && !entry.requests.includes(input.request)) {
    entry.requests.push(input.request);
  }
  if (input.blockIds) {
    for (const id of input.blockIds) {
      if (id && !entry.blockIds.includes(id)) entry.blockIds.push(id);
    }
  }
  if (input.waiting && input.waiting > 0) entry.waiting += input.waiting;
  if (input.counts) {
    if (!input.request || !entry.countedRequests.has(input.request)) {
      if (input.request) entry.countedRequests.add(input.request);
      entry.applied.push({
        request: input.request ?? "",
        changed: input.counts.changed,
        added: input.counts.added,
        removed: input.counts.removed,
        tablesAdded: input.counts.tables - input.counts.tablesRemoved,
        tablesRemoved: input.counts.tablesRemoved,
        filled: input.filled === true,
      });
    }
  }
}

export function noteChangesOf(
  of: NoteChangesState,
  ownMindId: string,
  liveTitle: (mindId: string, fallback: string) => string,
): NoteTurnChange[] {
  const ordered: TrackedNoteChange[] = [];
  const own = of.noteChanges.get(ownMindId);
  if (own) ordered.push(own);
  for (const entry of of.noteChanges.values()) {
    if (entry.mindId !== ownMindId) ordered.push(entry);
  }
  const result: NoteTurnChange[] = [];
  for (const entry of ordered) {
    let rawChanged = 0;
    let rawAdded = 0;
    let rawRemoved = 0;
    let rawTablesAdded = 0;
    let rawTablesRemoved = 0;
    let filled = false;
    for (const slice of entry.applied) {
      if (slice.request !== "" && of.waitingRequests.has(slice.request)) continue;
      rawChanged += slice.changed;
      rawAdded += slice.added;
      rawRemoved += slice.removed;
      rawTablesAdded += slice.tablesAdded;
      rawTablesRemoved += slice.tablesRemoved;
      if (slice.filled) filled = true;
    }
    const changed = Math.max(0, rawChanged);
    const added = Math.max(0, rawAdded);
    const removed = Math.min(changed, Math.max(0, rawRemoved));
    const tablesAdded = Math.max(0, rawTablesAdded);
    const tablesRemoved = Math.max(0, rawTablesRemoved);
    const waiting = Math.max(0, entry.waiting);
    if (
      !entry.created &&
      entry.applied.length === 0 &&
      entry.requests.length === 0 &&
      waiting === 0
    ) {
      continue;
    }
    const waitingRequests = entry.requests.filter((req) => of.waitingRequests.has(req));
    result.push({
      mindId: entry.mindId,
      title: liveTitle(entry.mindId, entry.title),
      ...(entry.created && { created: true as const }),
      ...(filled && { filled: true as const }),
      changed,
      added,
      removed,
      tablesAdded,
      tablesRemoved,
      waiting,
      requests: [...entry.requests],
      ...(entry.requests.length > 0 && { waitingRequests }),
      blockIds: [...entry.blockIds],
    });
  }
  return result;
}

export function landedSnapshotOf(
  of: NoteChangesState & {
    written: string;
    applied: NoteChangeApplied[];
    waiting: ReadonlyMap<string, { mindId: string; title: string; count: number }>;
    made: readonly { mindId: string; title: string }[];
  },
  hostMindId: string,
  liveTitle: (mindId: string, fallback: string) => string,
) {
  return {
    reply: of.written.trim(),
    applied: of.applied,
    waiting: [...of.waiting.values()].map((item) => ({
      ...item,
      title: liveTitle(item.mindId, item.title),
    })),
    made: of.made.map((item) => ({ ...item, title: liveTitle(item.mindId, item.title) })),
    noteChanges: noteChangesOf(of, hostMindId, liveTitle),
    waitingRequests: of.waitingRequests,
  };
}
