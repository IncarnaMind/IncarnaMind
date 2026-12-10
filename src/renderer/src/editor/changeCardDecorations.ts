/**
 * Editor decorations for Change Cards (#3655):
 * 1. Opening a Change Card marks every Proposal in that card's group in the Note
 *    (`.proposal-current`), even when the editor selection is elsewhere.
 * 2. Persisted applied AI changes (`MIND_SETTINGS_FIELD.appliedChange`) stay quietly marked on
 *    their Blocks (`.applied-change-block`) across typing elsewhere and across reloads.
 */
import { type Editor, Extension } from "@tiptap/core";
import { type EditorState, Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import type * as Y from "yjs";
import { BLOCK_ID_ATTRIBUTE, MIND_SETTINGS_FIELD } from "../../../core/api";
import { APPLIED_CHANGE_KEY, appliedChangeRecordOf } from "../../../shared/appliedChangeRecord";
import { type ChangeCardGroup, groupChangeCards } from "./changeCards";
import {
  allLockedCardsOf,
  EMPTY_CARD_IDS as EMPTY_IDS,
  EMPTY_LOCKED_CARDS,
  resolveCardLocks,
  resolveCurrentHighlightIds,
  sameCardLockList,
  sameIdSet,
} from "./changeCardTargets";
import { pendingDomSelection } from "./heldSelection";
import {
  type PendingProposal,
  pendingAtSelection,
  pendingIn,
  proposalReviewKey,
  proposalsAt,
  proposalsIn,
} from "./proposalReview";

interface CardMarksState {
  selectedIds: ReadonlySet<string>;
  steppedIds: ReadonlySet<string>;
  shortcutTargetIds: ReadonlySet<string>;
  lockedIds: ReadonlySet<string>;
  frozenCards: readonly ReadonlySet<string>[];
  currentIds: ReadonlySet<string>;
  decorations: DecorationSet;
}

type CardMarksMeta =
  | { selectedIds: ReadonlySet<string> }
  | { steppedIds: ReadonlySet<string> }
  | { shortcutTargetIds: ReadonlySet<string> }
  | { refresh: true };

export const changeCardMarksKey = new PluginKey<CardMarksState>("changeCardMarks");

function yDocOf(state: EditorState): Y.Doc | null {
  return ySyncPluginKey.getState(state)?.binding?.doc ?? null;
}

function buildDecorations(
  state: EditorState,
  proposals: readonly PendingProposal[],
  currentIds: ReadonlySet<string>,
): DecorationSet {
  const decorations: Decoration[] = [];
  if (currentIds.size > 0) {
    for (const proposal of proposals) {
      if (!currentIds.has(proposal.id)) continue;
      for (const range of proposal.ranges) {
        if (range.from >= range.to) continue;
        decorations.push(
          range.node
            ? Decoration.node(range.from, range.to, { class: "proposal-current" })
            : Decoration.inline(range.from, range.to, { class: "proposal-current" }),
        );
      }
    }
  }
  const applied = appliedChangeRecordOf(yDocOf(state));
  if (applied && applied.blockIds.length > 0) {
    const wanted = new Set(applied.blockIds);
    state.doc.forEach((node, offset) => {
      const id: unknown = node.attrs[BLOCK_ID_ATTRIBUTE];
      if (typeof id === "string" && wanted.has(id)) {
        decorations.push(
          Decoration.node(offset, offset + node.nodeSize, {
            class: "applied-change-block",
            "data-applied-change": applied.id,
          }),
        );
      }
    });
  }
  return decorations.length > 0
    ? DecorationSet.create(state.doc, decorations)
    : DecorationSet.empty;
}

export function changeCardMarksPlugin(): Plugin<CardMarksState> {
  return new Plugin<CardMarksState>({
    key: changeCardMarksKey,
    state: {
      init: (_config, state) => {
        const review = proposalReviewKey.getState(state);
        const proposals = review ? review.proposals : proposalsIn(state.doc);
        const { activeLocked: lockedIds, frozenCards } = resolveCardLocks(
          state,
          proposals,
          EMPTY_IDS,
          EMPTY_LOCKED_CARDS,
          EMPTY_IDS,
          EMPTY_IDS,
          EMPTY_IDS,
          review?.hovered ?? null,
        );
        const lockedCards = allLockedCardsOf(lockedIds, frozenCards);
        const currentIds = resolveCurrentHighlightIds(
          state,
          proposals,
          EMPTY_IDS,
          EMPTY_IDS,
          EMPTY_IDS,
          lockedIds,
          lockedCards,
        );
        return {
          selectedIds: EMPTY_IDS,
          steppedIds: EMPTY_IDS,
          shortcutTargetIds: EMPTY_IDS,
          lockedIds,
          frozenCards,
          currentIds,
          decorations: buildDecorations(state, proposals, currentIds),
        };
      },
      apply(tr, value, _oldState, state): CardMarksState {
        const meta = tr.getMeta(changeCardMarksKey) as CardMarksMeta | undefined;
        let { selectedIds, steppedIds, shortcutTargetIds } = value;
        if (meta && "selectedIds" in meta) selectedIds = meta.selectedIds;
        if (meta && "steppedIds" in meta) steppedIds = meta.steppedIds;
        if (meta && "shortcutTargetIds" in meta) shortcutTargetIds = meta.shortcutTargetIds;
        const syncMeta = tr.getMeta(ySyncPluginKey) as { isChangeOrigin?: boolean } | undefined;
        const review = proposalReviewKey.getState(state);
        const proposals = review ? review.proposals : proposalsIn(state.doc);
        if (tr.selectionSet && !meta && !syncMeta?.isChangeOrigin) {
          selectedIds = EMPTY_IDS;
          shortcutTargetIds = EMPTY_IDS;
          if (steppedIds.size > 0) {
            const atSel = proposalsAt(proposals, state.selection);
            if (atSel.length > 0 && !atSel.some((each) => steppedIds.has(each.id))) {
              steppedIds = EMPTY_IDS;
            }
          }
        }
        const reviewMeta = tr.getMeta(proposalReviewKey) as { hovered?: string | null } | undefined;
        const hoveredId =
          reviewMeta && "hovered" in reviewMeta
            ? (reviewMeta.hovered ?? null)
            : tr.selectionSet
              ? null
              : (review?.hovered ?? null);
        const { activeLocked: lockedIds, frozenCards } = resolveCardLocks(
          state,
          proposals,
          value.lockedIds,
          value.frozenCards,
          selectedIds,
          steppedIds,
          shortcutTargetIds,
          hoveredId,
        );
        const lockedCards = allLockedCardsOf(lockedIds, frozenCards);
        const currentIds = resolveCurrentHighlightIds(
          state,
          proposals,
          selectedIds,
          steppedIds,
          shortcutTargetIds,
          lockedIds,
          lockedCards,
        );
        const currentUnchanged = sameIdSet(currentIds, value.currentIds);
        const lockedUnchanged =
          sameIdSet(lockedIds, value.lockedIds) && sameCardLockList(frozenCards, value.frozenCards);
        if (
          !meta &&
          !tr.docChanged &&
          currentUnchanged &&
          lockedUnchanged &&
          selectedIds === value.selectedIds &&
          steppedIds === value.steppedIds &&
          shortcutTargetIds === value.shortcutTargetIds
        ) {
          return value;
        }
        return {
          selectedIds,
          steppedIds,
          shortcutTargetIds,
          lockedIds,
          frozenCards,
          currentIds,
          decorations:
            !tr.docChanged && currentUnchanged && !(meta && "refresh" in meta)
              ? value.decorations
              : buildDecorations(state, proposals, currentIds),
        };
      },
    },
    view(view) {
      const doc = yDocOf(view.state);
      if (!doc) return {};
      const settings = doc.getMap<unknown>(MIND_SETTINGS_FIELD);
      let disposed = false;
      let queued = false;
      // Defer past the active Yjs transaction so ySyncPlugin updates view.state.doc before we dispatch;
      // dispatching synchronously inside settings.observe would sync stale ProseMirror state back to Yjs.
      const onSettings = (event: Y.YMapEvent<unknown>) => {
        if (!event.keysChanged.has(APPLIED_CHANGE_KEY) || disposed || queued) return;
        queued = true;
        queueMicrotask(() => {
          queued = false;
          if (disposed || view.isDestroyed) return;
          view.dispatch(
            view.state.tr.setMeta(changeCardMarksKey, {
              refresh: true,
            } satisfies CardMarksMeta),
          );
        });
      };
      settings.observe(onSettings);
      return {
        destroy() {
          disposed = true;
          settings.unobserve(onSettings);
        },
      };
    },
    props: {
      decorations: (state) => changeCardMarksKey.getState(state)?.decorations ?? null,
    },
  });
}

export const ChangeCardMarks = Extension.create({
  name: "changeCardMarks",

  addProseMirrorPlugins() {
    return [changeCardMarksPlugin()];
  },
});

function dispatchMarkMeta(editor: Editor, meta: CardMarksMeta): void {
  if (editor.isDestroyed) return;
  const pendingSel = pendingDomSelection(editor);
  if (pendingSel) {
    editor.view.dispatch(editor.state.tr.setSelection(pendingSel).setMeta("addToHistory", false));
  }
  editor.view.dispatch(editor.state.tr.setMeta(changeCardMarksKey, meta));
}

const toIdSet = (ids: readonly string[]): ReadonlySet<string> =>
  ids.length > 0 ? new Set(ids) : EMPTY_IDS;

export const setSelectedCardIds = (editor: Editor, ids: readonly string[]): void =>
  dispatchMarkMeta(editor, { selectedIds: toIdSet(ids) });

export function setSteppedCardIds(editor: Editor, ids: readonly string[]): void {
  if (editor.isDestroyed) return;
  const current = changeCardMarksKey.getState(editor.state)?.steppedIds ?? EMPTY_IDS;
  if (current.size === ids.length && ids.every((id) => current.has(id))) return;
  dispatchMarkMeta(editor, { steppedIds: toIdSet(ids) });
}

export const setShortcutTargetIds = (editor: Editor, ids: readonly string[]): void =>
  dispatchMarkMeta(editor, { shortcutTargetIds: toIdSet(ids) });

export const selectedCardIdsIn = (state: EditorState): ReadonlySet<string> =>
  changeCardMarksKey.getState(state)?.selectedIds ?? EMPTY_IDS;

export const steppedCardIdsIn = (state: EditorState): ReadonlySet<string> =>
  changeCardMarksKey.getState(state)?.steppedIds ?? EMPTY_IDS;

export const shortcutTargetIdsIn = (state: EditorState): ReadonlySet<string> =>
  changeCardMarksKey.getState(state)?.shortcutTargetIds ?? EMPTY_IDS;

export const lockedCardsIn = (state: EditorState): readonly ReadonlySet<string>[] => {
  const marks = changeCardMarksKey.getState(state);
  return marks ? allLockedCardsOf(marks.lockedIds, marks.frozenCards) : EMPTY_LOCKED_CARDS;
};

/** Groups waiting proposals in `state`, keeping the card currently under review from absorbing new arrivals (#4263). */
export const groupChangeCardsIn = (
  state: EditorState,
  proposals: readonly PendingProposal[] = pendingIn(state),
): ChangeCardGroup[] => groupChangeCards(state.doc, proposals, lockedCardsIn(state));

/**
 * Proposal ids targeted by a keyboard Accept/Reject shortcut at the current selection:
 * - For a non-empty selection, every proposal the selection touches (range review).
 * - For a collapsed caret sitting on a shared boundary between two adjacent proposals (e.g. after
 *   advancing onto a single-character insertion whose `from` equals the preceding proposal's `to`),
 *   narrows to the focused/stepped card (or selection-bound shortcutTargetIds when the narrow foot
 *   bar hides) so the adjacent preceding proposal is not resolved too.
 */
export function shortcutProposalIdsIn(state: EditorState): string[] {
  const atSel = pendingAtSelection(state);
  if (atSel.length <= 1 || !state.selection.empty) {
    return atSel.map((each) => each.id);
  }
  const marks = changeCardMarksKey.getState(state);
  for (const preferred of [
    marks?.selectedIds ?? EMPTY_IDS,
    marks?.steppedIds ?? EMPTY_IDS,
    marks?.shortcutTargetIds ?? EMPTY_IDS,
    marks?.lockedIds ?? EMPTY_IDS,
  ]) {
    if (preferred.size === 0) continue;
    const matched = atSel.filter((each) => preferred.has(each.id));
    if (matched.length > 0) return matched.map((each) => each.id);
  }
  const first = atSel[0];
  if (!first) return [];
  const card = groupChangeCardsIn(state).find((each) => each.ids.includes(first.id));
  if (card) {
    const matched = atSel.filter((each) => card.ids.includes(each.id));
    if (matched.length > 0) return matched.map((each) => each.id);
  }
  return [first.id];
}
