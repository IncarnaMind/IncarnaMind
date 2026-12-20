/**
 * Render-only ProseMirror decoration layer for streamed `propose_changes` drafts (#4046).
 * Text lives only in non-editable, non-selectable `Decoration.widget`s and never enters Yjs,
 * ProseMirror's document, Undo, sync, selection/copy, or Word export. Landing removes the draft
 * in the exact same ProseMirror transaction as the incoming Yjs `mind.update` so there is zero
 * empty frame and zero duplicate text.
 */

import { type Editor, Extension } from "@tiptap/core";
import { Fragment, type Node as ProseMirrorNode, Slice } from "@tiptap/pm/model";
import {
  AllSelection,
  type EditorState,
  NodeSelection,
  Plugin,
  PluginKey,
  Selection,
  TextSelection,
  type Transaction,
} from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import type * as Y from "yjs";
import type { NoteDraftAnchor, NoteDraftMode } from "../../../core/api";
import { BLOCK_ID_ATTRIBUTE, NOTE_TAB_NODE } from "../../../core/api";
import { proposalRequestOf } from "../../../shared/proposals";
import { mindLookOf } from "../../../shared/wordLook";
import {
  draftsForMind,
  LANDING_FALLBACK_MS,
  type LiveDraft,
  type MindDraftListenerEvent,
  removeLiveDraft,
  reportDraftGrowth,
  subscribeNoteDrafts,
} from "../noteDrafts";
import { clearLastInternalCopy } from "./lastInternalCopy";
import { VisibleTextSelection } from "./myNotes";
import { IncrementalDraftDom } from "./streamedDraftDom";
import { blockAt } from "./writingPlace";

export interface StreamedDraftOptions {
  mindId: string;
  doc: Y.Doc | null;
}

interface WidgetEntry {
  draftId: string;
  partIndex: number;
  anchor: NoteDraftAnchor;
  mode: NoteDraftMode;
  remove: boolean;
  dom: IncrementalDraftDom | null;
  measuredHeight: number;
}

interface HiddenRange {
  from: number;
  to: number;
  blockId: string;
}

interface PendingLanding {
  draftId: string;
  requestId: string;
  timer: ReturnType<typeof setTimeout> | null;
}

interface DraftPluginState {
  entries: ReadonlyMap<string, WidgetEntry>;
  pendingLandings: ReadonlyMap<string, PendingLanding>;
  decorations: DecorationSet;
  hidden: readonly HiddenRange[];
  hasWidget: boolean;
}

type DraftMeta =
  | {
      kind: "sync";
      entries: Map<string, WidgetEntry>;
      pendingLandings: Map<string, PendingLanding>;
    }
  | { kind: "dropDraft"; draftId: string };

export const streamedDraftKey = new PluginKey<DraftPluginState>("streamedDraft");

/**
 * Per-editor cache of measured heights of straight-in replaced blocks, keyed by `draftId:partIndex`.
 * Lives outside `addProseMirrorPlugins` because TipTap's `extensionManager.plugins` getter invokes
 * `addProseMirrorPlugins` fresh on every reconfigure (e.g. language switch) while the block is hidden.
 */
const cachedHeightsByEditor = new WeakMap<Editor, Map<string, number>>();

function cachedHeightsFor(editor: Editor): Map<string, number> {
  let map = cachedHeightsByEditor.get(editor);
  if (!map) {
    map = new Map();
    cachedHeightsByEditor.set(editor, map);
  }
  return map;
}

function topBlockEnd(doc: ProseMirrorNode, pos: number, size: number): number {
  const $pos = doc.resolve(pos);
  return $pos.depth === 0 ? pos + size : $pos.after(1);
}

function wordLookKeyFor(
  pmDoc: ProseMirrorNode,
  yDoc: Y.Doc | null,
  anchor: NoteDraftAnchor,
): string | null {
  if (!yDoc || mindLookOf(yDoc) !== "word") return null;
  const readKey = (node: ProseMirrorNode | null | undefined): string | null => {
    const key = node?.attrs?.wordLook;
    return typeof key === "string" && key !== "" ? key : null;
  };
  if (anchor.kind === "replace" || anchor.kind === "after") {
    const found = blockAt(pmDoc, anchor.blockId);
    const direct = readKey(found?.node);
    if (direct) return direct;
  }
  let fallback: string | null = null;
  pmDoc.forEach((child) => {
    if (child.type.name !== "paragraph") return;
    const key = readKey(child);
    if (key === null) return;
    if (anchor.kind === "end" || fallback === null) {
      fallback = key;
    }
  });
  return fallback;
}

function buildDraftView(
  doc: ProseMirrorNode,
  entries: ReadonlyMap<string, WidgetEntry>,
): { decorations: DecorationSet; hidden: readonly HiddenRange[]; hasWidget: boolean } {
  if (entries.size === 0) return { decorations: DecorationSet.empty, hidden: [], hasWidget: false };
  const decos: Decoration[] = [];
  const hidden: HiddenRange[] = [];
  let hasWidget = false;
  const pushWidget = (at: number, side: -1 | 1, dom: IncrementalDraftDom, key: string) => {
    hasWidget = true;
    decos.push(Decoration.widget(at, () => dom.root, { side, key, ignoreSelection: true }));
  };
  const sorted = [...entries.values()].sort((a, b) =>
    a.draftId === b.draftId ? a.partIndex - b.partIndex : a.draftId.localeCompare(b.draftId),
  );
  const firstNode = doc.firstChild;
  const topPos = firstNode?.type.name === NOTE_TAB_NODE ? firstNode.nodeSize : 0;

  for (const entry of sorted) {
    const { anchor, mode, remove, dom } = entry;
    const key = `streamed-draft:${entry.draftId}:${entry.partIndex}:${dom ? dom.instanceId : "rm"}`;

    if (anchor.kind === "replace") {
      const found = blockAt(doc, anchor.blockId);
      if (!found) continue;
      if (mode === "waiting") {
        decos.push(
          Decoration.node(found.pos, found.pos + found.node.nodeSize, {
            class: "proposal-node--delete",
            "data-testid": "streamed-draft-delete",
          }),
        );
        if (!remove && dom) {
          pushWidget(topBlockEnd(doc, found.pos, found.node.nodeSize), 1, dom, key);
        }
        continue;
      }
      if (remove) {
        decos.push(
          Decoration.node(found.pos, found.pos + found.node.nodeSize, {
            class: "mind-rewriting",
            "data-testid": "streamed-draft-rewriting",
          }),
        );
        continue;
      }
      // Straight-in replacement takes the old block's place from its first words without touching
      // the document; wait until content arrives so an empty announcement or late `remove: true`
      // never flashes a blank void (#4046).
      if (!dom?.hasContent) continue;
      const from = found.pos;
      const to = found.pos + found.node.nodeSize;
      hidden.push({ from, to, blockId: anchor.blockId });
      decos.push(
        Decoration.node(from, to, {
          class: "mind-rewriting-hidden",
          "aria-hidden": "true",
          "data-testid": "streamed-draft-replaced",
        }),
      );
      pushWidget(topBlockEnd(doc, found.pos, found.node.nodeSize), 1, dom, key);
      continue;
    }

    if (remove || !dom) continue;

    if (anchor.kind === "top") {
      pushWidget(topPos, -1, dom, key);
      continue;
    }

    if (anchor.kind === "after") {
      const found = blockAt(doc, anchor.blockId);
      const at = found ? topBlockEnd(doc, found.pos, found.node.nodeSize) : doc.content.size;
      pushWidget(at, 1, dom, key);
      continue;
    }

    // end
    pushWidget(doc.content.size, 1, dom, key);
  }
  hidden.sort((a, b) => a.from - b.from);
  return { decorations: DecorationSet.create(doc, decos), hidden, hasWidget };
}

function mapHiddenRanges(hidden: readonly HiddenRange[], tr: Transaction): readonly HiddenRange[] {
  if (hidden.length === 0) return hidden;
  const mapped: HiddenRange[] = [];
  for (const range of hidden) {
    const from = tr.mapping.map(range.from, 1);
    const to = tr.mapping.map(range.to, -1);
    if (from < to) mapped.push({ from, to, blockId: range.blockId });
  }
  return mapped;
}

const withinHidden = (hidden: readonly { from: number; to: number }[], pos: number) =>
  hidden.find((range) => pos > range.from && pos < range.to);

function shownTextNear(
  doc: ProseMirrorNode,
  hidden: readonly { from: number; to: number }[],
  pos: number,
  dir: 1 | -1,
): Selection | null {
  let at = pos;
  for (;;) {
    const found = Selection.findFrom(doc.resolve(at), dir, true);
    if (!found) return null;
    const range = withinHidden(hidden, found.from);
    if (!range) return found;
    at = dir > 0 ? range.to : range.from;
  }
}

function mergeHiddenRanges(
  existing: readonly { from: number; to: number }[],
  added: readonly { from: number; to: number }[],
): { from: number; to: number }[] {
  const all = [...existing, ...added].sort((a, b) => a.from - b.from || a.to - b.to);
  const merged: { from: number; to: number }[] = [];
  for (const range of all) {
    const prev = merged.at(-1);
    if (prev && range.from <= prev.to) {
      prev.to = Math.max(prev.to, range.to);
    } else {
      merged.push({ from: range.from, to: range.to });
    }
  }
  return merged;
}

function spanningVisible(
  doc: ProseMirrorNode,
  selection: Selection,
  hidden: readonly { from: number; to: number }[],
  anchor: number,
  head: number,
): TextSelection {
  const combined =
    selection instanceof VisibleTextSelection
      ? mergeHiddenRanges(selection.hidden, hidden)
      : hidden;
  const from = Math.min(anchor, head);
  const to = Math.max(anchor, head);
  const across = combined.some((range) => range.from >= from && range.to <= to);
  return across
    ? new VisibleTextSelection(doc.resolve(anchor), doc.resolve(head), combined)
    : TextSelection.create(doc, anchor, head);
}

function collapsedFallback(doc: ProseMirrorNode, selection: Selection): Selection | null {
  if (selection.empty) return null;
  const fallback = Selection.near(doc.resolve(0), 1);
  return fallback.eq(selection) ? null : fallback;
}

function visibleSelection(
  state: EditorState,
  hidden: readonly HiddenRange[],
  before: Selection,
): Selection | null {
  const { doc, selection } = state;
  if (selection instanceof AllSelection) {
    const start = shownTextNear(doc, hidden, 0, 1);
    const end = shownTextNear(doc, hidden, doc.content.size, -1);
    return start && end
      ? spanningVisible(doc, selection, hidden, start.from, end.to)
      : collapsedFallback(doc, selection);
  }
  if (selection instanceof NodeSelection) {
    if (withinHidden(hidden, selection.from + 1)) {
      return (
        shownTextNear(doc, hidden, selection.from, 1) ??
        shownTextNear(doc, hidden, 0, 1) ??
        collapsedFallback(doc, selection)
      );
    }
    const { from, to } = selection;
    if (!hidden.some((range) => range.from >= from && range.to <= to)) return null;
    const start = shownTextNear(doc, hidden, from, 1);
    const end = shownTextNear(doc, hidden, to, -1);
    return start && end && start.from >= from && end.to <= to
      ? spanningVisible(doc, selection, hidden, start.from, end.to)
      : collapsedFallback(doc, selection);
  }
  if (!(selection instanceof TextSelection)) return null;
  const dir: 1 | -1 = selection.head >= before.head ? 1 : -1;
  const moveOut = (pos: number, toward: 1 | -1) =>
    withinHidden(hidden, pos)
      ? (
          shownTextNear(doc, hidden, pos, toward) ??
          shownTextNear(doc, hidden, pos, toward === 1 ? -1 : 1)
        )?.head
      : pos;
  const head = moveOut(selection.head, dir);
  const anchor = moveOut(selection.anchor, selection.anchor <= selection.head ? 1 : -1);
  if (head === undefined || anchor === undefined) return collapsedFallback(doc, selection);
  const want = spanningVisible(doc, selection, hidden, anchor, head);
  const from = Math.min(anchor, head);
  const to = Math.max(anchor, head);
  const coversHidden =
    !(want instanceof VisibleTextSelection) ||
    (selection instanceof VisibleTextSelection &&
      hidden.every(
        (range) =>
          range.from < from ||
          range.to > to ||
          selection.hidden.some((kept) => kept.from <= range.from && kept.to >= range.to),
      ));
  const same =
    want.anchor === selection.anchor &&
    want.head === selection.head &&
    want instanceof VisibleTextSelection === selection instanceof VisibleTextSelection &&
    coversHidden;
  return same ? null : want;
}

function edgeDepth(node: ProseMirrorNode | null, side: "first" | "last"): number {
  let depth = 0;
  let cur = node;
  while (cur && !cur.isLeaf) {
    depth += 1;
    cur = side === "first" ? cur.firstChild : cur.lastChild;
  }
  return depth;
}

function stripHiddenFromSlice(
  slice: Slice,
  state: EditorState,
  hidden: readonly HiddenRange[],
): Slice {
  if (hidden.length === 0 || slice.content.childCount === 0) return slice;
  // A selection wholly inside one hidden block slices inline content without the block wrapper.
  const { from, to } = state.selection;
  if (hidden.some((range) => from >= range.from && to <= range.to)) return Slice.empty;
  const hiddenNodes = new Set(
    hidden.flatMap((range) => {
      const node = state.doc.nodeAt(range.from);
      return node ? [node] : [];
    }),
  );
  const hiddenIds = new Set(hidden.map((range) => range.blockId));
  const isHidden = (node: ProseMirrorNode): boolean => {
    if (hiddenNodes.has(node)) return true;
    const id = node.attrs[BLOCK_ID_ATTRIBUTE];
    return typeof id === "string" && id !== "" && hiddenIds.has(id);
  };

  let changed = false;
  let droppedFirst = false;
  let droppedLast = false;
  const filterFragment = (fragment: Fragment, topLevel: boolean): Fragment => {
    const kept: ProseMirrorNode[] = [];
    const total = fragment.childCount;
    let localChanged = false;
    for (let i = 0; i < total; i += 1) {
      const child = fragment.child(i);
      if (isHidden(child)) {
        changed = true;
        localChanged = true;
        if (topLevel && i === 0) droppedFirst = true;
        if (topLevel && i === total - 1) droppedLast = true;
        continue;
      }
      if (child.isTextblock || child.isLeaf) {
        kept.push(child);
        continue;
      }
      const inner = filterFragment(child.content, false);
      if (inner === child.content) {
        kept.push(child);
      } else {
        localChanged = true;
        const next = child.type.validContent(inner)
          ? child.copy(inner)
          : child.type.createAndFill(child.attrs, inner);
        if (next) kept.push(next);
      }
    }
    return localChanged ? Fragment.from(kept) : fragment;
  };

  const kept = filterFragment(slice.content, true);
  if (!changed) return slice;
  if (kept.childCount === 0) return Slice.empty;
  const openStart = droppedFirst
    ? 0
    : Math.min(slice.openStart, edgeDepth(kept.firstChild, "first"));
  const openEnd = droppedLast ? 0 : Math.min(slice.openEnd, edgeDepth(kept.lastChild, "last"));
  return new Slice(kept, openStart, openEnd);
}

function isFirstVisibleBlock(element: HTMLElement): boolean {
  if (element.classList.contains("note-tab-start")) return true;
  const win = element.ownerDocument.defaultView;
  for (let prev = element.previousElementSibling; prev; prev = prev.previousElementSibling) {
    if (!(prev instanceof HTMLElement)) continue;
    if (
      prev.classList.contains("note-tab-hidden") ||
      prev.classList.contains("my-notes-hidden") ||
      prev.classList.contains("answer-folded") ||
      prev.classList.contains("mind-writing") ||
      prev.classList.contains("applied-line--band") ||
      prev.getAttribute("data-type") === "noteTab"
    ) {
      continue;
    }
    const style = win?.getComputedStyle?.(prev);
    if (style?.display === "none" || style?.position === "absolute") continue;
    return false;
  }
  return true;
}

const entryKey = (draftId: string, partIndex: number) => `${draftId}:${partIndex}`;

export const StreamedDraft = Extension.create<StreamedDraftOptions>({
  name: "streamedDraft",

  addOptions() {
    return { mindId: "", doc: null };
  },

  addProseMirrorPlugins() {
    const { mindId, doc: yDoc } = this.options;
    const editor: Editor = this.editor;
    const cachedHeights = cachedHeightsFor(editor);

    return [
      new Plugin<DraftPluginState>({
        key: streamedDraftKey,
        state: {
          init: () => ({
            entries: new Map(),
            pendingLandings: new Map(),
            decorations: DecorationSet.empty,
            hidden: [],
            hasWidget: false,
          }),
          apply: (tr, prev, _oldState, newState) => {
            const meta = tr.getMeta(streamedDraftKey) as DraftMeta | undefined;
            if (meta?.kind === "sync") {
              return {
                entries: meta.entries,
                pendingLandings: meta.pendingLandings,
                ...buildDraftView(newState.doc, meta.entries),
              };
            }
            if (meta?.kind === "dropDraft") {
              const entries = new Map(prev.entries);
              for (const [k, v] of entries) {
                if (v.draftId === meta.draftId) entries.delete(k);
              }
              const pendingLandings = new Map(prev.pendingLandings);
              const landed = pendingLandings.get(meta.draftId);
              if (landed?.timer) clearTimeout(landed.timer);
              pendingLandings.delete(meta.draftId);
              return {
                entries,
                pendingLandings,
                ...buildDraftView(newState.doc, entries),
              };
            }

            // Atomic zero-flash landing swap: when the Yjs update carrying a pending landing
            // commits into ProseMirror, clear the draft in this exact same transaction.
            const ySyncMeta = tr.getMeta(ySyncPluginKey);
            if (prev.pendingLandings.size > 0 && (ySyncMeta?.isChangeOrigin || tr.docChanged)) {
              const toDrop: string[] = [];
              for (const pending of prev.pendingLandings.values()) {
                const requestPresent =
                  yDoc !== null && proposalRequestOf(yDoc, pending.requestId) !== null;
                if (requestPresent || ySyncMeta?.isChangeOrigin) {
                  toDrop.push(pending.draftId);
                }
              }
              if (toDrop.length > 0) {
                const entries = new Map(prev.entries);
                const pendingLandings = new Map(prev.pendingLandings);
                for (const draftId of toDrop) {
                  for (const [k, v] of entries) {
                    if (v.draftId === draftId) entries.delete(k);
                  }
                  const landed = pendingLandings.get(draftId);
                  if (landed?.timer) clearTimeout(landed.timer);
                  pendingLandings.delete(draftId);
                  removeLiveDraft(mindId, draftId, false);
                }
                return {
                  entries,
                  pendingLandings,
                  ...buildDraftView(newState.doc, entries),
                };
              }
            }

            if (prev.entries.size === 0) return prev;
            if (ySyncMeta?.isChangeOrigin) {
              return {
                ...prev,
                ...buildDraftView(newState.doc, prev.entries),
              };
            }
            if (tr.docChanged) {
              return {
                ...prev,
                decorations: prev.decorations.map(tr.mapping, tr.doc),
                hidden: mapHiddenRanges(prev.hidden, tr),
              };
            }
            return prev;
          },
        },
        appendTransaction(transactions, before, state) {
          const prevHidden = streamedDraftKey.getState(before)?.hidden ?? [];
          const hidden = streamedDraftKey.getState(state)?.hidden ?? [];
          if (hidden.length === 0) {
            if (prevHidden.length > 0 && state.selection instanceof VisibleTextSelection) {
              return state.tr
                .setSelection(
                  TextSelection.create(state.doc, state.selection.anchor, state.selection.head),
                )
                .setMeta("addToHistory", false);
            }
            return null;
          }
          const moved = transactions.some((tr) => tr.selectionSet);
          if (!moved && !(state.selection instanceof AllSelection)) return null;
          const want = visibleSelection(state, hidden, before.selection);
          return want ? state.tr.setSelection(want).setMeta("addToHistory", false) : null;
        },
        props: {
          decorations: (state) => streamedDraftKey.getState(state)?.decorations ?? null,
          handleTextInput(view, _from, _to, text) {
            const hidden = streamedDraftKey.getState(view.state)?.hidden;
            if (!hidden?.length || !(view.state.selection instanceof VisibleTextSelection)) {
              return false;
            }
            view.dispatch(view.state.tr.insertText(text).scrollIntoView());
            return true;
          },
          transformCopied(slice, view) {
            const hidden = streamedDraftKey.getState(view.state)?.hidden;
            return hidden?.length ? stripHiddenFromSlice(slice, view.state, hidden) : slice;
          },
          handleDOMEvents: {
            copy(view, event) {
              const hidden = streamedDraftKey.getState(view.state)?.hidden;
              if (!hidden?.length) return false;
              const { from, to, empty } = view.state.selection;
              if (empty || !hidden.some((range) => from >= range.from && to <= range.to)) {
                return false;
              }
              event.preventDefault();
              clearLastInternalCopy();
              event.clipboardData?.clearData();
              event.clipboardData?.setData("text/plain", "");
              event.clipboardData?.setData("text/html", "");
              return true;
            },
            cut(view, event) {
              const hidden = streamedDraftKey.getState(view.state)?.hidden;
              if (!hidden?.length) return false;
              const { from, to, empty } = view.state.selection;
              if (empty || !hidden.some((range) => from >= range.from && to <= range.to)) {
                return false;
              }
              event.preventDefault();
              return true;
            },
            dragstart(view, event) {
              const hidden = streamedDraftKey.getState(view.state)?.hidden;
              if (!hidden?.length) return false;
              const { selection } = view.state;
              const from = Math.min(selection.anchor, selection.head, selection.from);
              const to = Math.max(selection.anchor, selection.head, selection.to);
              if (!hidden.some((range) => range.from >= from && range.to <= to)) return false;
              event.preventDefault();
              return true;
            },
          },
        },
        view: (editorView: EditorView) => {
          if (!mindId) return {};
          const ownerDoc = editorView.dom.ownerDocument;
          const entries = new Map<string, WidgetEntry>();
          const pendingLandings = new Map<string, PendingLanding>();

          const measureReplacedBlock = (entry: WidgetEntry) => {
            if (
              entry.anchor.kind !== "replace" ||
              entry.mode !== "apply" ||
              entry.remove ||
              !entry.dom ||
              entry.measuredHeight > 0
            ) {
              return;
            }
            const found = blockAt(editorView.state.doc, entry.anchor.blockId);
            if (!found) return;
            const nodeDom = editorView.nodeDOM(found.pos);
            const first =
              found.pos === 0 || (nodeDom instanceof HTMLElement && isFirstVisibleBlock(nodeDom));
            entry.dom.setFirstBlock(first);
            const cacheKey = entryKey(entry.draftId, entry.partIndex);
            let height = 0;
            if (nodeDom instanceof HTMLElement) {
              const rect = nodeDom.getBoundingClientRect();
              height = rect.height > 0 ? rect.height : nodeDom.offsetHeight;
            }
            if (height > 0) {
              entry.measuredHeight = height;
              cachedHeights.set(cacheKey, height);
              entry.dom.setMinHeight(height);
            } else {
              const cached = cachedHeights.get(cacheKey) ?? 0;
              if (cached > 0) {
                entry.measuredHeight = cached;
                entry.dom.setMinHeight(cached);
              }
            }
          };

          const clearCachedHeights = (draftId: string) => {
            const prefix = `${draftId}:`;
            for (const key of [...cachedHeights.keys()]) {
              if (key.startsWith(prefix)) cachedHeights.delete(key);
            }
          };

          const syncPlugin = () => {
            if (editor.isDestroyed) return;
            editorView.dispatch(
              editorView.state.tr.setMeta(streamedDraftKey, {
                kind: "sync",
                entries: new Map(entries),
                pendingLandings: new Map(pendingLandings),
              } satisfies DraftMeta),
            );
          };

          const dropDraftLocal = (draftId: string) => {
            clearCachedHeights(draftId);
            let changed = false;
            for (const [k, v] of [...entries]) {
              if (v.draftId === draftId) {
                entries.delete(k);
                changed = true;
              }
            }
            const pending = pendingLandings.get(draftId);
            if (pending?.timer) clearTimeout(pending.timer);
            if (pendingLandings.delete(draftId)) changed = true;
            if (changed && !editor.isDestroyed) {
              editorView.dispatch(
                editorView.state.tr.setMeta(streamedDraftKey, {
                  kind: "dropDraft",
                  draftId,
                } satisfies DraftMeta),
              );
            }
          };

          const ensureWidget = (
            draft: LiveDraft,
            partIndex: number,
            anchor: NoteDraftAnchor,
            remove: boolean,
          ): { entry: WidgetEntry; structuralChange: boolean } => {
            const key = entryKey(draft.draftId, partIndex);
            const existing = entries.get(key);
            if (existing) {
              const anchorChanged =
                JSON.stringify(existing.anchor) !== JSON.stringify(anchor) ||
                existing.remove !== remove;
              if (anchorChanged) {
                existing.anchor = anchor;
                existing.remove = remove;
                existing.measuredHeight = 0;
                if (remove) existing.dom = null;
              }
              return { entry: existing, structuralChange: anchorChanged };
            }
            const wordLookKey = wordLookKeyFor(editorView.state.doc, yDoc, anchor);
            const dom = remove
              ? null
              : new IncrementalDraftDom({
                  doc: ownerDoc,
                  mode: draft.mode,
                  wordLookKey,
                  draftId: draft.draftId,
                  partIndex,
                });
            const entry: WidgetEntry = {
              draftId: draft.draftId,
              partIndex,
              anchor,
              mode: draft.mode,
              remove,
              dom,
              measuredHeight: 0,
            };
            entries.set(key, entry);
            return { entry, structuralChange: true };
          };

          // Hydrate any drafts already streaming before this editor mounted (Case 4 & Case 15).
          let hydrated = false;
          let lastElement: HTMLElement | null = null;
          for (const draft of draftsForMind(mindId)) {
            if (
              draft.pendingLandingRequestId !== null &&
              yDoc !== null &&
              proposalRequestOf(yDoc, draft.pendingLandingRequestId) !== null
            ) {
              removeLiveDraft(mindId, draft.draftId, false);
              continue;
            }
            for (const part of [...draft.parts.values()].sort((a, b) => a.index - b.index)) {
              const { entry } = ensureWidget(draft, part.index, part.anchor, part.remove);
              if (entry.dom && part.text !== "") {
                entry.dom.append(part.text);
                if (entry.dom.hasContent) measureReplacedBlock(entry);
                lastElement = entry.dom.root;
              }
              hydrated = true;
            }
            if (draft.pendingLandingRequestId) {
              const draftId = draft.draftId;
              const requestId = draft.pendingLandingRequestId;
              const timer = setTimeout(() => {
                removeLiveDraft(mindId, draftId, false);
                dropDraftLocal(draftId);
              }, LANDING_FALLBACK_MS);
              pendingLandings.set(draftId, { draftId, requestId, timer });
            }
          }
          const syncDraftAttr = (active: boolean) => {
            const dom = editorView.dom;
            const frame = dom.closest<HTMLElement>(".mind-editor-frame");
            if (active) {
              if (dom.dataset.streamedDraft !== "true") dom.dataset.streamedDraft = "true";
              if (frame && frame.dataset.streamedDraft !== "true") {
                frame.dataset.streamedDraft = "true";
              }
            } else {
              if (dom.dataset.streamedDraft !== undefined) delete dom.dataset.streamedDraft;
              if (frame && frame.dataset.streamedDraft !== undefined) {
                delete frame.dataset.streamedDraft;
              }
            }
          };

          if (hydrated) {
            syncPlugin();
            syncDraftAttr(streamedDraftKey.getState(editorView.state)?.hasWidget ?? false);
            if (lastElement) reportDraftGrowth(mindId, lastElement);
          }

          const handleEvent = (event: MindDraftListenerEvent) => {
            if (editor.isDestroyed) return;
            if (event.kind === "reset") {
              const draft = event.draft;
              for (const [key, entry] of [...entries]) {
                if (entry.draftId === draft.draftId) entries.delete(key);
              }
              let grownElement: HTMLElement | null = null;
              for (const part of [...draft.parts.values()].sort((a, b) => a.index - b.index)) {
                const { entry } = ensureWidget(draft, part.index, part.anchor, part.remove);
                if (entry.dom && part.text !== "") {
                  entry.dom.append(part.text);
                  if (entry.dom.hasContent) measureReplacedBlock(entry);
                  grownElement = entry.dom.root;
                }
              }
              syncPlugin();
              if (grownElement) reportDraftGrowth(mindId, grownElement);
              return;
            }
            if (event.kind === "delta") {
              let structuralChange = false;
              let grownElement: HTMLElement | null = null;
              for (const delta of event.deltas) {
                const { entry, structuralChange: changed } = ensureWidget(
                  event.draft,
                  delta.index,
                  delta.anchor,
                  delta.remove,
                );
                if (changed) structuralChange = true;
                const hadContent = entry.dom?.hasContent ?? false;
                if (entry.dom && delta.textDelta !== "") {
                  entry.dom.append(delta.textDelta);
                  grownElement = entry.dom.root;
                }
                if (!hadContent && entry.dom?.hasContent) {
                  measureReplacedBlock(entry);
                  structuralChange = true;
                }
              }
              if (structuralChange) syncPlugin();
              if (grownElement) reportDraftGrowth(mindId, grownElement);
              return;
            }
            if (event.kind === "landing") {
              // If the Yjs update already beat the event, clear immediately; otherwise arm swap.
              if (yDoc !== null && proposalRequestOf(yDoc, event.requestId) !== null) {
                removeLiveDraft(mindId, event.draftId, false);
                dropDraftLocal(event.draftId);
                return;
              }
              const existing = pendingLandings.get(event.draftId);
              if (existing?.timer) clearTimeout(existing.timer);
              const timer = setTimeout(() => {
                removeLiveDraft(mindId, event.draftId, false);
                dropDraftLocal(event.draftId);
              }, LANDING_FALLBACK_MS);
              pendingLandings.set(event.draftId, {
                draftId: event.draftId,
                requestId: event.requestId,
                timer,
              });
              syncPlugin();
              return;
            }
            dropDraftLocal(event.draftId);
          };

          const unsubscribe = subscribeNoteDrafts(mindId, handleEvent);

          return {
            update: (view) => {
              // Keep our closure maps synced if `state.apply` atomically dropped a landed draft.
              const pluginState = streamedDraftKey.getState(view.state);
              syncDraftAttr(pluginState?.hasWidget ?? false);
              if (!pluginState) return;
              const liveDraftIds = new Set(draftsForMind(mindId).map((d) => d.draftId));
              for (const [key, entry] of [...entries]) {
                if (!pluginState.entries.has(key)) {
                  entries.delete(key);
                  if (!liveDraftIds.has(entry.draftId)) cachedHeights.delete(key);
                }
              }
              for (const [draftId, pending] of [...pendingLandings]) {
                if (!pluginState.pendingLandings.has(draftId)) {
                  if (pending.timer) clearTimeout(pending.timer);
                  pendingLandings.delete(draftId);
                }
              }
            },
            destroy: () => {
              unsubscribe();
              syncDraftAttr(false);
              for (const pending of pendingLandings.values()) {
                if (pending.timer) clearTimeout(pending.timer);
              }
              pendingLandings.clear();
              entries.clear();
            },
          };
        },
      }),
    ];
  },
});
