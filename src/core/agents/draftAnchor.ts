import type { NoteDraftAnchor } from "../api";
import {
  type AskedChange,
  createChangePlacer,
  isFirstWriteAddOnly,
  PARAGRAPH_NAME,
  type Say,
} from "./noteWritePlace";
import { InvalidNoteWrite } from "./noteWriteRefusal";
import { resolveVersionedChanges, type ValidNoteVersion } from "./noteWriteVersion";
import type { NamedChange } from "./proposals";
import { AgentRefusedError } from "./refusals";

const NOOP_SAY: Say = () => "";

/** Parses one streamed draft change's paragraph and `remove` flag with `parseChanges`'s rules. */
export function parseDraftAskedChange(paragraph: string, remove: boolean): AskedChange | null {
  const name = paragraph.trim();
  const read = PARAGRAPH_NAME.exec(name);
  if (!read) return null;
  const n = read[1] === undefined ? null : Number(read[1]);
  const isEnd = read[3] === "end";
  const plus = read[2] === "+";
  if (remove) {
    if (n === null || plus || isEnd) return null;
    return { kind: "remove", name, n };
  }
  if (isEnd) return { kind: "add", name, n: null, end: true, text: "x" };
  if (n === null || plus) return { kind: "add", name, n, text: "x" };
  return { kind: "rewrite", name, n, text: "x" };
}

/** Whether a change may draw immediately on an empty Note before `version` arrives (#4107). */
export function canDrawWithoutVersion(
  paragraph: string,
  remove: boolean,
  emptyNote: boolean,
  hasHeld: boolean,
): boolean {
  if (remove || hasHeld || !emptyNote) return false;
  const parsed = parseDraftAskedChange(paragraph, false);
  return parsed !== null && isFirstWriteAddOnly([parsed]);
}

/** Replays already-drawn parts onto a newly versioned resolver, returning its final anchor or null if invalid. */
export function replayDrawnParts(
  parts: Iterable<{ index: number; paragraph: string; remove: boolean }>,
  resolveAnchor: (
    paragraph: string,
    previous: NoteDraftAnchor | null,
    remove?: boolean,
  ) => NoteDraftAnchor | null,
): { ok: true; lastAnchor: NoteDraftAnchor | null } | { ok: false } {
  let cursor: NoteDraftAnchor | null = null;
  for (const existing of [...parts].sort((a, b) => a.index - b.index)) {
    cursor = resolveAnchor(existing.paragraph, cursor, existing.remove);
    if (!cursor) return { ok: false };
  }
  return { ok: true, lastAnchor: cursor };
}

/** Resolves streamed draft anchors through the same version and placement rules as landed writes. */
export function createDraftAnchorResolver(
  inspected: ValidNoteVersion,
): (
  paragraph: string,
  previous: NoteDraftAnchor | null,
  remove?: boolean,
) => NoteDraftAnchor | null {
  const { note } = inspected;
  const place = createChangePlacer(note, NOOP_SAY);
  let isOpening = true;
  return (paragraph, previous, remove = false) => {
    const next = parseDraftAskedChange(paragraph, remove);
    if (!next) return null;
    let resolvedChange: AskedChange | undefined;
    let placed: NamedChange;
    try {
      resolvedChange = resolveVersionedChanges(inspected, [next], NOOP_SAY, isOpening).changes[0];
      if (!resolvedChange) return null;
      placed = place(resolvedChange);
    } catch (error) {
      if (error instanceof AgentRefusedError || error instanceof InvalidNoteWrite) return null;
      throw error;
    }
    isOpening = false;
    if (placed.kind !== "add") {
      const block = note.paragraphs[placed.at];
      return block ? { kind: "replace", blockId: block.blockId } : null;
    }
    if (resolvedChange.kind === "add" && resolvedChange.end) return { kind: "end" };
    if (resolvedChange.kind === "add" && resolvedChange.n === null) {
      if (previous) {
        return previous.kind === "replace"
          ? { kind: "after", blockId: previous.blockId }
          : previous;
      }
      return { kind: "end" };
    }
    if (placed.after === null) return { kind: "top" };
    const block = note.paragraphs[placed.after];
    return block ? { kind: "after", blockId: block.blockId } : null;
  };
}
