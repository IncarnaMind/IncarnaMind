import type { MessageKey, MessageParams } from "./i18n";

export interface NoteReadBatch {
  /** Non-empty trimmed names of the first two unique Documents read; may repeat when two share a name. */
  readonly names: readonly string[];
  readonly total: number;
  readonly folderId?: string;
  readonly folder?: string;
}

export interface NoteReadSegment {
  readonly text: string;
  readonly clip?: true;
}

export type NoteReadKind = "did" | "doing" | "item";

export type NoteReadSay = (key: MessageKey, params?: MessageParams) => string;

export interface NamedReadItem {
  readonly id: string;
  readonly name: string | null | undefined;
}

export interface ReadFolderInfo {
  readonly id: string;
  readonly name: string | null | undefined;
}

export interface SummarizedNoteRead {
  readonly documentIds: readonly string[];
  readonly summary: string;
  readonly readBatch?: NoteReadBatch;
}

export interface ReadCountEntry {
  readonly documentId?: string;
  readonly documentIds?: readonly string[];
  readonly readBatch?: NoteReadBatch;
}

export function countUniqueReads(entries: readonly ReadCountEntry[]): number {
  const ids = new Set<string>();
  let extra = 0;
  for (const entry of entries) {
    if (entry.documentIds !== undefined) {
      for (const id of entry.documentIds) ids.add(id);
    } else if (entry.documentId !== undefined && entry.documentId !== "") {
      ids.add(entry.documentId);
    } else if (entry.readBatch !== undefined) {
      extra += entry.readBatch.total;
    } else {
      extra += 1;
    }
  }
  return ids.size + extra;
}

/**
 * Splits a translated message into fixed and clippable name segments while preserving `translate`'s
 * Chinese–Latin boundary spacing by keeping each value's first and last code point on its marker.
 */
function renderClipped(
  key: MessageKey,
  params: MessageParams,
  clipped: Readonly<Record<string, string>>,
  say: NoteReadSay,
): NoteReadSegment[] {
  const entries = Object.entries(clipped);
  if (entries.length === 0) return [{ text: say(key, params) }];

  let mark = "\u0000";
  while (entries.some(([, value]) => value.includes(mark))) {
    mark = String.fromCharCode(mark.charCodeAt(0) + 1);
  }

  const markedParams: Record<string, string | number> = { ...params };
  const tokens: { token: string; value: string }[] = [];
  for (const [index, [name, value]] of entries.entries()) {
    const chars = Array.from(value);
    const firstChar = chars[0] ?? "";
    const lastChar = chars.at(-1) ?? "";
    const token = `${firstChar}${mark}${index}${mark}${lastChar}`;
    markedParams[name] = token;
    tokens.push({ token, value });
  }

  const rendered = say(key, markedParams);
  const segments: NoteReadSegment[] = [];
  let cursor = 0;
  while (cursor < rendered.length) {
    let bestAt = -1;
    let best: { token: string; value: string } | undefined;
    for (const candidate of tokens) {
      const at = rendered.indexOf(candidate.token, cursor);
      if (at !== -1 && (bestAt === -1 || at < bestAt)) {
        bestAt = at;
        best = candidate;
      }
    }
    if (bestAt === -1 || !best) {
      segments.push({ text: rendered.slice(cursor) });
      break;
    }
    if (bestAt > cursor) segments.push({ text: rendered.slice(cursor, bestAt) });
    segments.push({ text: best.value, clip: true });
    cursor = bestAt + best.token.length;
  }
  return segments;
}

const FOLDER_KEYS: Record<NoteReadKind, { one: MessageKey; other: MessageKey }> = {
  did: {
    one: "noteAsk.did.read_passages.folder.one",
    other: "noteAsk.did.read_passages.folder",
  },
  doing: {
    one: "noteAsk.doing.read_passages.folder.one",
    other: "noteAsk.doing.read_passages.folder",
  },
  item: {
    one: "noteColumn.readDoc.folder.one",
    other: "noteColumn.readDoc.folder",
  },
};

const BATCH_KEYS: Record<
  NoteReadKind,
  {
    two: MessageKey;
    more: MessageKey;
    oneMore: MessageKey;
    count: MessageKey;
    one: MessageKey | null;
    any: MessageKey;
  }
> = {
  did: {
    two: "noteAsk.did.read_passages.two",
    more: "noteAsk.did.read_passages.more",
    oneMore: "noteAsk.did.read_passages.oneMore",
    count: "noteColumn.readDocs",
    one: "noteAsk.did.read_passages",
    any: "noteColumn.readDoc.any",
  },
  doing: {
    two: "noteAsk.doing.read_passages.two",
    more: "noteAsk.doing.read_passages.more",
    oneMore: "noteAsk.doing.read_passages.oneMore",
    count: "noteColumn.readingDocs",
    one: "noteAsk.doing.read_passages",
    any: "noteAsk.doing.read_passages.any",
  },
  item: {
    two: "noteColumn.readDoc.two",
    more: "noteColumn.readDoc.more",
    oneMore: "noteColumn.readDoc.oneMore",
    count: "noteColumn.readDoc.count",
    one: null,
    any: "noteColumn.readDoc.any",
  },
};

export function noteReadSegments(
  batch: NoteReadBatch,
  kind: NoteReadKind,
  say: NoteReadSay,
): NoteReadSegment[] {
  const folder = batch.folder?.trim() ?? "";
  if (folder !== "") {
    if (batch.total > 0) {
      const key = batch.total === 1 ? FOLDER_KEYS[kind].one : FOLDER_KEYS[kind].other;
      return renderClipped(key, { total: batch.total }, { folder }, say);
    }
    const oneKey = BATCH_KEYS[kind].one;
    return oneKey
      ? renderClipped(oneKey, { agent: "" }, { summary: folder }, say)
      : [{ text: folder, clip: true }];
  }

  const keys = BATCH_KEYS[kind];
  const [first, second] = batch.names;
  if (first !== undefined && second !== undefined) {
    const key = batch.total > 2 ? keys.more : keys.two;
    return renderClipped(
      key,
      { count: Math.max(0, batch.total - 2), total: batch.total },
      { first, second },
      say,
    );
  }
  if (first !== undefined) {
    if (batch.total > 1) {
      return renderClipped(
        keys.oneMore,
        { count: batch.total - 1, total: batch.total },
        { first },
        say,
      );
    }
    return keys.one
      ? renderClipped(keys.one, { agent: "" }, { summary: first }, say)
      : [{ text: first, clip: true }];
  }
  if (batch.total > 1) {
    return [{ text: say(keys.count, { count: batch.total }) }];
  }
  return [{ text: say(keys.any) }];
}

export function noteReadText(batch: NoteReadBatch, kind: NoteReadKind, say: NoteReadSay): string {
  return noteReadSegments(batch, kind, say)
    .map((segment) => segment.text)
    .join("");
}

export function summarizeNoteRead(
  items: readonly NamedReadItem[],
  folder: ReadFolderInfo | null | undefined,
  say: NoteReadSay,
): SummarizedNoteRead {
  const seen = new Set<string>();
  const documentIds: string[] = [];
  const names: string[] = [];
  for (const item of items) {
    if (item.id === "" || seen.has(item.id)) continue;
    seen.add(item.id);
    documentIds.push(item.id);
    if (documentIds.length <= 2) {
      const trimmed = (item.name ?? "").trim();
      if (trimmed !== "") names.push(trimmed);
    }
  }
  const folderName = (folder?.name ?? "").trim();
  const total = documentIds.length;

  if (folderName !== "" && total > 0) {
    const readBatch: NoteReadBatch = {
      names,
      total,
      ...(folder?.id ? { folderId: folder.id } : {}),
      folder: folderName,
    };
    return { documentIds, summary: noteReadText(readBatch, "item", say), readBatch };
  }
  if (folderName !== "") {
    return { documentIds, summary: folderName };
  }
  if (total === 0) {
    return { documentIds, summary: "" };
  }
  if (total === 1) {
    return { documentIds, summary: names[0] ?? "" };
  }
  const readBatch: NoteReadBatch = {
    names,
    total,
    ...(folder?.id ? { folderId: folder.id } : {}),
  };
  return { documentIds, summary: noteReadText(readBatch, "item", say), readBatch };
}
