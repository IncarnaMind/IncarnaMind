/**
 * In-memory live Note draft store for streamed `propose_changes` inputs (#4046).
 * Holds transient per-call text only while an AI writes a call — never persisted to SQLite,
 * never written to Yjs, never synced, never in Undo, and never in Word exports.
 */

import type {
  NoteDraftAnchor,
  NoteDraftEvent,
  NoteDraftMode,
  NoteDraftPart,
  NoteDraftSnapshot,
  OwnAiDraftChangeDelta,
} from "../api";

export interface DraftCallChange {
  paragraph: string;
  remove?: boolean;
  text?: string;
}

export interface DraftCallMatch {
  callId?: string;
  version?: string;
  changes?: readonly DraftCallChange[];
}

export interface DraftTargetResolver {
  emptyNote: boolean;
  hasSelection: boolean;
  resolveAnchor(paragraph: string, previous: NoteDraftAnchor | null): NoteDraftAnchor | null;
  modeFor(
    parts: readonly { anchor: NoteDraftAnchor; remove: boolean; text: string }[],
  ): NoteDraftMode;
}

interface StoredPart {
  index: number;
  paragraph: string;
  anchor: NoteDraftAnchor;
  remove: boolean;
  text: string;
}

interface HeldPart {
  index: number;
  paragraph: string;
  remove: boolean;
  text: string;
}

interface ActiveDraft {
  draftId: string;
  callId: string;
  conversationId: string;
  mindId: string;
  version?: string;
  mode: NoteDraftMode;
  revision: number;
  completed: boolean;
  emitted: boolean;
  skippedSelectionRewrite: boolean;
  skipped: Map<number, HeldPart>;
  parts: Map<number, StoredPart>;
  held: Map<number, HeldPart>;
  lastAnchor: NoteDraftAnchor | null;
  resolver: DraftTargetResolver;
}

export interface StreamedDraftDeltaInput {
  conversationId: string;
  callId: string;
  mindId: string;
  version?: string;
  changes: readonly OwnAiDraftChangeDelta[];
  resolveTarget: (mindId: string, version?: string) => DraftTargetResolver | null;
}

const END_ADD = /^¶end\+$/;
const ZERO_ADD = /^¶0\+$/;
const BARE_ADD = /^¶\+$/;

function canDrawWithoutVersion(
  paragraph: string,
  remove: boolean,
  emptyNote: boolean,
  hasHeld: boolean,
  hasResolvedAnchor: boolean,
): boolean {
  if (remove) return false;
  const trimmed = paragraph.trim();
  if (END_ADD.test(trimmed)) return true;
  if (emptyNote && (ZERO_ADD.test(trimmed) || BARE_ADD.test(trimmed))) return true;
  if (!hasHeld && hasResolvedAnchor && BARE_ADD.test(trimmed)) return true;
  return false;
}

function rawChangesOf(draft: ActiveDraft): { paragraph: string; remove: boolean; text: string }[] {
  const combined: { index: number; paragraph: string; remove: boolean; text: string }[] = [];
  for (const part of draft.parts.values()) {
    combined.push({
      index: part.index,
      paragraph: part.paragraph,
      remove: part.remove,
      text: part.text,
    });
  }
  for (const held of draft.held.values()) {
    combined.push({
      index: held.index,
      paragraph: held.paragraph,
      remove: held.remove,
      text: held.text,
    });
  }
  for (const skipped of draft.skipped.values()) {
    combined.push({
      index: skipped.index,
      paragraph: skipped.paragraph,
      remove: skipped.remove,
      text: skipped.text,
    });
  }
  combined.sort((a, b) => a.index - b.index);
  return combined;
}

function matchesChanges(draft: ActiveDraft, incoming: readonly DraftCallChange[]): boolean {
  const mine = rawChangesOf(draft);
  if (mine.length !== incoming.length) return false;
  for (let i = 0; i < mine.length; i += 1) {
    const a = mine[i];
    const b = incoming[i];
    if (!a || !b) return false;
    if (a.paragraph.trim() !== b.paragraph.trim()) return false;
    if (a.remove !== (b.remove === true)) return false;
    if (!a.remove && a.text.trim() !== (b.text ?? "").trim()) return false;
  }
  return true;
}

function sameParagraphs(draft: ActiveDraft, incoming: readonly DraftCallChange[]): boolean {
  const mine = rawChangesOf(draft);
  if (mine.length !== incoming.length) return false;
  for (let i = 0; i < mine.length; i += 1) {
    const a = mine[i];
    const b = incoming[i];
    if (!a || !b) return false;
    if (a.paragraph.trim() !== b.paragraph.trim()) return false;
    if (a.remove !== (b.remove === true)) return false;
  }
  return true;
}

/**
 * Coordinates live Note drafts across all running own-AI conversations:
 * emits incremental `delta` events for active streams, `landing` right before a Yjs edit commits
 * (so the renderer swaps in the same ProseMirror transaction with zero flash), and `clear` on
 * refusal, error, or Stop.
 */
export function createStreamedDrafts(emit: (event: NoteDraftEvent) => void) {
  const active = new Map<string, ActiveDraft>();
  let revision = 0;

  const draftIdOf = (conversationId: string, callId: string) => `${conversationId}:${callId}`;

  const findMatchingDrafts = (
    conversationId: string,
    mindId: string,
    match?: DraftCallMatch,
  ): ActiveDraft[] => {
    if (match?.callId) {
      const exact = active.get(draftIdOf(conversationId, match.callId));
      return exact && exact.mindId === mindId ? [exact] : [];
    }
    const candidates: ActiveDraft[] = [];
    for (const draft of active.values()) {
      if (draft.conversationId === conversationId && draft.mindId === mindId) {
        candidates.push(draft);
      }
    }
    if (candidates.length === 0) return [];

    if (match?.changes && match.changes.length > 0) {
      const exact = candidates.filter((draft) => matchesChanges(draft, match.changes ?? []));
      if (exact.length > 0) {
        const versioned =
          match.version === undefined
            ? exact
            : exact.filter(
                (draft) => draft.version === undefined || draft.version === match.version,
              );
        const pool = versioned.length > 0 ? versioned : exact;
        const completed = pool.filter((draft) => draft.completed);
        return completed.length > 0 ? completed : pool;
      }
      return candidates.filter(
        (draft) => draft.completed && sameParagraphs(draft, match.changes ?? []),
      );
    }

    const completed = candidates.filter((draft) => draft.completed);
    return completed.length > 0 ? completed : candidates;
  };

  return {
    applyDelta(input: StreamedDraftDeltaInput): boolean {
      const draftId = draftIdOf(input.conversationId, input.callId);
      const cleanVersion =
        typeof input.version === "string" && input.version.trim() !== ""
          ? input.version.trim()
          : undefined;
      let draft = active.get(draftId);
      if (!draft) {
        const target = input.resolveTarget(input.mindId, cleanVersion);
        if (!target) return false;
        draft = {
          draftId,
          callId: input.callId,
          conversationId: input.conversationId,
          mindId: input.mindId,
          ...(cleanVersion !== undefined ? { version: cleanVersion } : {}),
          mode: target.modeFor([]),
          revision: 0,
          completed: false,
          emitted: false,
          skippedSelectionRewrite: false,
          skipped: new Map(),
          parts: new Map(),
          held: new Map(),
          lastAnchor: null,
          resolver: target,
        };
        active.set(draftId, draft);
      }

      const deltaParts: NoteDraftPart[] = [];

      const recordSkipped = (index: number, paragraph: string, remove: boolean, text: string) => {
        draft.skipped.set(index, { index, paragraph, remove, text });
      };

      const skipForSelection = (
        index: number,
        paragraph: string,
        anchor: NoteDraftAnchor,
        remove: boolean,
        text: string,
      ): boolean => {
        if (!draft.resolver.hasSelection) return false;
        if (!remove && anchor.kind !== "replace") return false;
        draft.skippedSelectionRewrite = true;
        recordSkipped(index, paragraph, remove, text);
        return true;
      };

      // If `version` arrived after changes were held back, re-resolve against that version now.
      if (cleanVersion !== undefined && draft.version === undefined) {
        const nextResolver = input.resolveTarget(input.mindId, cleanVersion);
        if (!nextResolver) return false;
        draft.version = cleanVersion;
        draft.resolver = nextResolver;
        const heldOrdered = [...draft.held.values()].sort((a, b) => a.index - b.index);
        draft.held.clear();
        for (const held of heldOrdered) {
          if (draft.skippedSelectionRewrite && BARE_ADD.test(held.paragraph.trim())) {
            recordSkipped(held.index, held.paragraph, held.remove, held.text);
            continue;
          }
          const anchor = draft.resolver.resolveAnchor(held.paragraph, draft.lastAnchor);
          if (
            !anchor ||
            skipForSelection(held.index, held.paragraph, anchor, held.remove, held.text)
          ) {
            continue;
          }
          const part: StoredPart = {
            index: held.index,
            paragraph: held.paragraph,
            anchor,
            remove: held.remove,
            text: held.text,
          };
          draft.parts.set(held.index, part);
          draft.lastAnchor = anchor;
          deltaParts.push({
            index: part.index,
            anchor: part.anchor,
            remove: part.remove,
            ...(part.text !== "" ? { textDelta: part.text } : {}),
          });
        }
      }

      for (const change of input.changes) {
        const existingSkipped = draft.skipped.get(change.index);
        if (existingSkipped) {
          if (change.remove === true) existingSkipped.remove = true;
          if (change.textDelta) existingSkipped.text += change.textDelta;
          continue;
        }
        const existingHeld = draft.held.get(change.index);
        if (existingHeld) {
          if (change.remove === true) existingHeld.remove = true;
          if (change.textDelta) existingHeld.text += change.textDelta;
          continue;
        }
        let part = draft.parts.get(change.index);
        if (!part) {
          if (change.paragraph === undefined) continue;
          if (draft.skippedSelectionRewrite && BARE_ADD.test(change.paragraph.trim())) {
            recordSkipped(
              change.index,
              change.paragraph,
              change.remove === true,
              change.textDelta ?? "",
            );
            continue;
          }
          if (
            draft.version === undefined &&
            !canDrawWithoutVersion(
              change.paragraph,
              change.remove === true,
              draft.resolver.emptyNote,
              draft.held.size > 0,
              draft.lastAnchor !== null,
            )
          ) {
            if (draft.resolver.hasSelection && change.remove === true) {
              draft.skippedSelectionRewrite = true;
              recordSkipped(change.index, change.paragraph, true, change.textDelta ?? "");
              continue;
            }
            draft.held.set(change.index, {
              index: change.index,
              paragraph: change.paragraph,
              remove: change.remove === true,
              text: change.textDelta ?? "",
            });
            continue;
          }
          const anchor = draft.resolver.resolveAnchor(change.paragraph, draft.lastAnchor);
          if (
            !anchor ||
            skipForSelection(
              change.index,
              change.paragraph,
              anchor,
              change.remove === true,
              change.textDelta ?? "",
            )
          ) {
            continue;
          }
          part = {
            index: change.index,
            paragraph: change.paragraph,
            anchor,
            remove: change.remove === true,
            text: "",
          };
          draft.parts.set(change.index, part);
          draft.lastAnchor = anchor;
        } else if (change.remove === true) {
          if (draft.resolver.hasSelection) {
            draft.parts.delete(change.index);
            draft.skippedSelectionRewrite = true;
            recordSkipped(change.index, part.paragraph, true, part.text + (change.textDelta ?? ""));
            continue;
          }
          part.remove = true;
        }
        if (change.textDelta) {
          part.text += change.textDelta;
        }
        deltaParts.push({
          index: part.index,
          anchor: part.anchor,
          remove: part.remove,
          ...(change.textDelta !== undefined && change.textDelta !== ""
            ? { textDelta: change.textDelta }
            : {}),
        });
      }

      if (draft.parts.size === 0) return false;
      const orderedParts = [...draft.parts.values()].sort((a, b) => a.index - b.index);
      const nextMode = draft.resolver.modeFor(orderedParts);
      const modeChanged = draft.emitted && nextMode !== draft.mode;
      draft.mode = nextMode;

      if (deltaParts.length === 0 && !modeChanged) return false;
      revision += 1;
      draft.revision = revision;
      draft.emitted = true;
      emit({
        kind: "delta",
        draftId: draft.draftId,
        conversationId: draft.conversationId,
        mindId: draft.mindId,
        mode: draft.mode,
        revision,
        parts: deltaParts,
      });
      return true;
    },

    markCompleted(conversationId: string, callId: string): void {
      const draft = active.get(draftIdOf(conversationId, callId));
      if (draft) draft.completed = true;
    },

    landing(
      conversationId: string,
      mindId: string,
      requestId: string,
      match?: DraftCallMatch,
    ): boolean {
      const matched = findMatchingDrafts(conversationId, mindId, match);
      if (matched.length === 0) return false;
      if (matched.length > 1) {
        // Ambiguous match across identical parallel drafts with no call ID: clear all matching
        // drafts with no landing swap rather than guessing and leaving a sibling stranded.
        for (const draft of matched) {
          active.delete(draft.draftId);
          if (!draft.emitted) continue;
          revision += 1;
          emit({ kind: "clear", draftId: draft.draftId, mindId: draft.mindId, revision });
        }
        return false;
      }
      const draft = matched[0];
      if (!draft) return false;
      active.delete(draft.draftId);
      if (!draft.emitted) return false;
      revision += 1;
      emit({ kind: "landing", draftId: draft.draftId, mindId, requestId, revision });
      return true;
    },

    clearForCall(conversationId: string, mindId: string, match?: DraftCallMatch): void {
      const matched = findMatchingDrafts(conversationId, mindId, match);
      for (const draft of matched) {
        active.delete(draft.draftId);
        if (!draft.emitted) continue;
        revision += 1;
        emit({ kind: "clear", draftId: draft.draftId, mindId: draft.mindId, revision });
      }
    },

    clearCall(conversationId: string, callId: string): void {
      const draftId = draftIdOf(conversationId, callId);
      const draft = active.get(draftId);
      if (!draft) return;
      active.delete(draftId);
      if (!draft.emitted) return;
      revision += 1;
      emit({ kind: "clear", draftId, mindId: draft.mindId, revision });
    },

    clearConversation(conversationId: string): void {
      for (const [draftId, draft] of [...active]) {
        if (draft.conversationId !== conversationId) continue;
        active.delete(draftId);
        if (!draft.emitted) continue;
        revision += 1;
        emit({ kind: "clear", draftId, mindId: draft.mindId, revision });
      }
    },

    hasActiveFor(conversationId: string, mindId: string): boolean {
      for (const draft of active.values()) {
        if (
          draft.conversationId === conversationId &&
          draft.mindId === mindId &&
          draft.emitted &&
          draft.parts.size > 0
        ) {
          return true;
        }
      }
      return false;
    },

    snapshots(): NoteDraftSnapshot[] {
      const out: NoteDraftSnapshot[] = [];
      for (const draft of active.values()) {
        if (!draft.emitted || draft.parts.size === 0) continue;
        out.push({
          draftId: draft.draftId,
          conversationId: draft.conversationId,
          mindId: draft.mindId,
          mode: draft.mode,
          revision: draft.revision,
          parts: [...draft.parts.values()]
            .sort((a, b) => a.index - b.index)
            .map((part) => ({
              index: part.index,
              anchor: part.anchor,
              remove: part.remove,
              text: part.text,
            })),
        });
      }
      return out;
    },
  };
}

export type StreamedDrafts = ReturnType<typeof createStreamedDrafts>;
