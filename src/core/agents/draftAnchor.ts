import type { NoteDraftAnchor, NoteDraftPart, NoteDraftSnapshot } from "../api";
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
import { mayBeOpenMarker, withoutMarkerLines } from "./replyWritingMarker";
import type { ActiveDraft, DraftTargetResolver, StoredPart } from "./streamedDraftTypes";

/** Whether `anchor` is drawn over or beside a Block the User changed after the draft read it. */
export const overUserEdit = (
  draft: Pick<ActiveDraft, "changedBlocks" | "removedBlocks">,
  anchor: NoteDraftAnchor,
): boolean =>
  "blockId" in anchor &&
  (draft.removedBlocks.has(anchor.blockId) ||
    (anchor.kind === "replace" && draft.changedBlocks.has(anchor.blockId)));

export type ShownDraftUpdate = { kind: "delta"; delta: string } | { kind: "replace"; text: string };

/**
 * Advances `part.shownText` from its accumulated raw `part.text` through `showText` and returns
 * the suffix to append, a full replacement when earlier text changed (such as spacing or a
 * mid-stream Settings name change, #4893), or `undefined` when nothing new is ready yet (#4864).
 */
export function advanceShownDraftPart(
  part: StoredPart,
  addedDelta?: string,
  showText?: (raw: string) => string,
): ShownDraftUpdate | undefined {
  const first = part.shownText === "";
  if (first) {
    if (mayBeOpenMarker(part.text)) return undefined;
    part.text = withoutMarkerLines(part.text);
  }
  if (!showText) {
    if (addedDelta !== undefined && !first) {
      if (addedDelta === "") return undefined;
      part.shownText += addedDelta;
      return { kind: "delta", delta: addedDelta };
    }
    if (part.text === part.shownText) return undefined;
    const delta = part.text.slice(part.shownText.length);
    part.shownText = part.text;
    return { kind: "delta", delta };
  }
  const next = showText(part.text);
  if (next === part.shownText) return undefined;
  if (next.startsWith(part.shownText)) {
    const delta = next.slice(part.shownText.length);
    part.shownText = next;
    return { kind: "delta", delta };
  }
  part.shownText = next;
  return { kind: "replace", text: next };
}

/** Builds a `NoteDraftPart` payload from a `StoredPart` and its `ShownDraftUpdate`. */
export const draftPartFromUpdate = (
  part: StoredPart,
  update: ShownDraftUpdate | undefined,
): NoteDraftPart => ({
  index: part.index,
  anchor: part.anchor,
  remove: part.remove,
  ...(update?.kind === "delta" && update.delta ? { textDelta: update.delta } : {}),
  ...(update?.kind === "replace" ? { text: update.text } : {}),
});

/** Re-checks parts not in `touched` when `showText` is active (e.g. mid-stream Settings name change). */
export function untouchedDraftUpdates(
  parts: Iterable<StoredPart>,
  touched: ReadonlySet<number>,
  showText: ((raw: string) => string) | undefined,
): NoteDraftPart[] {
  if (!showText) return [];
  const out: NoteDraftPart[] = [];
  for (const part of parts) {
    if (touched.has(part.index)) continue;
    const update = advanceShownDraftPart(part, "", showText);
    if (update !== undefined) out.push(draftPartFromUpdate(part, update));
  }
  return out;
}

export function snapshotDrafts(drafts: Iterable<ActiveDraft>): NoteDraftSnapshot[] {
  const out: NoteDraftSnapshot[] = [];
  for (const draft of drafts) {
    if (!draft.emitted || draft.parts.size === 0) continue;
    const parts = [...draft.parts.values()]
      .sort((a, b) => a.index - b.index)
      .map(({ index, anchor, remove, shownText }) => ({
        index,
        anchor,
        remove,
        text: shownText,
      }));
    out.push({
      draftId: draft.draftId,
      conversationId: draft.conversationId,
      mindId: draft.mindId,
      mode: draft.mode,
      revision: draft.revision,
      parts,
    });
  }
  return out;
}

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

const sameAnchor = (a: NoteDraftAnchor, b: NoteDraftAnchor): boolean =>
  a.kind === b.kind && ("blockId" in a ? "blockId" in b && a.blockId === b.blockId : true);

/**
 * A streamed draft checked again on `next` after its Note changed: the resolver and last anchor to
 * keep, or null when it could no longer land where its parts are drawn (#4392). A draft drawn
 * without a version was drawn only because the Note was empty.
 */
export function redrawnOn(
  draft: {
    version?: string;
    versionlessInsert?: boolean;
    parts: ReadonlyMap<
      number,
      { index: number; paragraph: string; remove: boolean; anchor: NoteDraftAnchor }
    >;
    lastAnchor: NoteDraftAnchor | null;
  },
  next: DraftTargetResolver | null,
): { resolver: DraftTargetResolver; lastAnchor: NoteDraftAnchor | null } | null {
  if (!next) return null;
  if (draft.parts.size === 0) return { resolver: next, lastAnchor: draft.lastAnchor };
  if (draft.version === undefined && !draft.versionlessInsert && !next.emptyNote) return null;
  let cursor: NoteDraftAnchor | null = null;
  for (const part of [...draft.parts.values()].sort((a, b) => a.index - b.index)) {
    cursor = next.resolveAnchor(part.paragraph, cursor, part.remove);
    if (!cursor || !sameAnchor(cursor, part.anchor)) return null;
  }
  return { resolver: next, lastAnchor: cursor };
}

/**
 * Resolves streamed draft anchors through the same version and placement rules as landed writes.
 * `emptyNote`: the Note holds no text yet, as a first write sees it.
 */
export function createDraftAnchorResolver(
  inspected: ValidNoteVersion,
  emptyNote = false,
  versionlessInsert = false,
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
      resolvedChange = resolveVersionedChanges(
        inspected,
        [next],
        NOOP_SAY,
        isOpening,
        versionlessInsert,
      ).changes[0];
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
    // On an empty titled Note an end add lands after the title, above the empty line, which
    // has no name; drawn at the end it would sit under that line and jump as it lands (#4392).
    const atEnd = (): NoteDraftAnchor => {
      const block = placed.after === null ? undefined : note.paragraphs[placed.after];
      return emptyNote && block ? { kind: "after", blockId: block.blockId } : { kind: "end" };
    };
    if (resolvedChange.kind === "add" && resolvedChange.end) return atEnd();
    if (resolvedChange.kind === "add" && resolvedChange.n === null) {
      if (previous) {
        return previous.kind === "replace"
          ? { kind: "after", blockId: previous.blockId }
          : previous;
      }
      return atEnd();
    }
    if (placed.after === null) return { kind: "top" };
    const block = note.paragraphs[placed.after];
    return block ? { kind: "after", blockId: block.blockId } : null;
  };
}
