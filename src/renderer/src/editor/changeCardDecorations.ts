/**
 * Editor decorations for Change Cards (#3655):
 * 1. Opening or hovering a Change Card marks every Proposal in that card's group in the Note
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
import { pendingAtSelection, proposalsIn } from "./proposalReview";

interface CardMarksState {
  selectedIds: ReadonlySet<string>;
  hoveredIds: ReadonlySet<string>;
  steppedIds: ReadonlySet<string>;
  shortcutTargetIds: ReadonlySet<string>;
  decorations: DecorationSet;
}

type CardMarksMeta =
  | { selectedIds: ReadonlySet<string> }
  | { hoveredIds: ReadonlySet<string> }
  | { steppedIds: ReadonlySet<string> }
  | { shortcutTargetIds: ReadonlySet<string> }
  | { refresh: true };

export const changeCardMarksKey = new PluginKey<CardMarksState>("changeCardMarks");

const EMPTY_IDS: ReadonlySet<string> = new Set();

function yDocOf(state: EditorState): Y.Doc | null {
  return ySyncPluginKey.getState(state)?.binding?.doc ?? null;
}

function buildDecorations(
  state: EditorState,
  selectedIds: ReadonlySet<string>,
  hoveredIds: ReadonlySet<string>,
  steppedIds: ReadonlySet<string>,
): DecorationSet {
  const decorations: Decoration[] = [];
  if (selectedIds.size > 0 || hoveredIds.size > 0 || steppedIds.size > 0) {
    for (const proposal of proposalsIn(state.doc)) {
      const marked =
        selectedIds.has(proposal.id) || hoveredIds.has(proposal.id) || steppedIds.has(proposal.id);
      if (!marked) continue;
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
      init: (_config, state) => ({
        selectedIds: EMPTY_IDS,
        hoveredIds: EMPTY_IDS,
        steppedIds: EMPTY_IDS,
        shortcutTargetIds: EMPTY_IDS,
        decorations: buildDecorations(state, EMPTY_IDS, EMPTY_IDS, EMPTY_IDS),
      }),
      apply(tr, value, _oldState, state): CardMarksState {
        const meta = tr.getMeta(changeCardMarksKey) as CardMarksMeta | undefined;
        let { selectedIds, hoveredIds, steppedIds, shortcutTargetIds } = value;
        if (meta && "selectedIds" in meta) selectedIds = meta.selectedIds;
        if (meta && "hoveredIds" in meta) hoveredIds = meta.hoveredIds;
        if (meta && "steppedIds" in meta) steppedIds = meta.steppedIds;
        if (meta && "shortcutTargetIds" in meta) shortcutTargetIds = meta.shortcutTargetIds;
        if (tr.selectionSet && !meta) {
          selectedIds = EMPTY_IDS;
          shortcutTargetIds = EMPTY_IDS;
        }
        const marksUnchanged =
          selectedIds === value.selectedIds &&
          hoveredIds === value.hoveredIds &&
          steppedIds === value.steppedIds;
        if (
          !meta &&
          !tr.docChanged &&
          marksUnchanged &&
          shortcutTargetIds === value.shortcutTargetIds
        ) {
          return value;
        }
        return {
          selectedIds,
          hoveredIds,
          steppedIds,
          shortcutTargetIds,
          decorations:
            !tr.docChanged && marksUnchanged && !(meta && "refresh" in meta)
              ? value.decorations
              : buildDecorations(state, selectedIds, hoveredIds, steppedIds),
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

export function setSelectedCardIds(editor: Editor, ids: readonly string[]): void {
  if (editor.isDestroyed) return;
  const next = ids.length > 0 ? new Set(ids) : EMPTY_IDS;
  editor.view.dispatch(
    editor.state.tr.setMeta(changeCardMarksKey, { selectedIds: next } satisfies CardMarksMeta),
  );
}

export function setHoveredCardIds(editor: Editor, ids: readonly string[]): void {
  if (editor.isDestroyed) return;
  const next = ids.length > 0 ? new Set(ids) : EMPTY_IDS;
  editor.view.dispatch(
    editor.state.tr.setMeta(changeCardMarksKey, { hoveredIds: next } satisfies CardMarksMeta),
  );
}

export function setSteppedCardIds(editor: Editor, ids: readonly string[]): void {
  if (editor.isDestroyed) return;
  const current = changeCardMarksKey.getState(editor.state)?.steppedIds ?? EMPTY_IDS;
  if (current.size === ids.length && ids.every((id) => current.has(id))) return;
  const next = ids.length > 0 ? new Set(ids) : EMPTY_IDS;
  editor.view.dispatch(
    editor.state.tr.setMeta(changeCardMarksKey, { steppedIds: next } satisfies CardMarksMeta),
  );
}

export function setShortcutTargetIds(editor: Editor, ids: readonly string[]): void {
  if (editor.isDestroyed) return;
  const next = ids.length > 0 ? new Set(ids) : EMPTY_IDS;
  editor.view.dispatch(
    editor.state.tr.setMeta(changeCardMarksKey, {
      shortcutTargetIds: next,
    } satisfies CardMarksMeta),
  );
}

export const selectedCardIdsIn = (state: EditorState): ReadonlySet<string> =>
  changeCardMarksKey.getState(state)?.selectedIds ?? EMPTY_IDS;

export const steppedCardIdsIn = (state: EditorState): ReadonlySet<string> =>
  changeCardMarksKey.getState(state)?.steppedIds ?? EMPTY_IDS;

export const shortcutTargetIdsIn = (state: EditorState): ReadonlySet<string> =>
  changeCardMarksKey.getState(state)?.shortcutTargetIds ?? EMPTY_IDS;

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
  ]) {
    if (preferred.size === 0) continue;
    const matched = atSel.filter((each) => preferred.has(each.id));
    if (matched.length > 0) return matched.map((each) => each.id);
  }
  return atSel.map((each) => each.id);
}
