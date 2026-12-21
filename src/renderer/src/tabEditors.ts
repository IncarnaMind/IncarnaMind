/**
 * Kept Tiptap `Editor` instances per open Note tab (#3188): switching to another tab detaches the
 * editor's DOM instead of destroying and rebuilding its schema, ProseMirror state, plugin states,
 * node views and paragraphs from Yjs on every switch. Bounded by an LRU cap so memory stays
 * predictable when many tabs are open, and cleared when a tab closes or its Note is deleted.
 */
import type { Editor } from "@tiptap/core";
import type * as Y from "yjs";
import type { MindEditorHost } from "./editor/mindEditorHost";
import { onTabCopyEnd } from "./tabCopies";

/** Maximum kept hidden Note editors; active mounted editors are never evicted. */
export const MAX_KEPT_EDITORS = 24;

interface KeptEditor {
  key: string;
  doc: Y.Doc;
  readOnly: boolean;
  history: Y.UndoManager | null;
  editor: Editor;
  host: MindEditorHost;
  mounted: number;
  shown: number;
  pendingDestroy: boolean;
}

type KeepAliveEditor = Editor & { keepAlive?: boolean };

const kept = new Map<string, KeptEditor>();
const byEditor = new WeakMap<Editor, KeptEditor>();
const hosts = new WeakMap<Editor, MindEditorHost>();
const keyOf = (tabId: string, mindId: string) => `${tabId}\n${mindId}`;

let listening = false;
function followTabEnds(): void {
  if (listening) return;
  listening = true;
  onTabCopyEnd((tabId, mindId) => destroyTabEditor(tabId, mindId));
}

function finishDestroy(entry: KeptEditor): void {
  (entry.editor as KeepAliveEditor).keepAlive = false;
  entry.host.dragHandle = null;
  if (!entry.editor.isDestroyed) entry.editor.destroy();
}

function evictOverflow(): void {
  if (kept.size <= MAX_KEPT_EDITORS) return;
  for (const [key, entry] of kept) {
    if (kept.size <= MAX_KEPT_EDITORS) break;
    if (entry.mounted > 0) continue;
    kept.delete(key);
    finishDestroy(entry);
  }
}

/** The mutable host registered for `editor`, if it was created by `createMindEditor`. */
export const hostOfEditor = (editor: Editor): MindEditorHost | null => hosts.get(editor) ?? null;

/** Whether `editor` is a kept tab editor currently hidden (unmounted from its tab). */
export function isDetachedTabEditor(editor: Editor): boolean {
  const entry = byEditor.get(editor);
  return entry !== undefined && entry.shown === 0;
}

/** Associates a standalone (non-tab) editor with its host. */
export function attachEditorHost(editor: Editor, host: MindEditorHost): void {
  hosts.set(editor, host);
}

/**
 * Returns the tab's kept `Editor` if its `(doc, readOnly, history)` still match, otherwise builds
 * and caches a new one. Marks the editor `keepAlive` so `EditorContent` detaches rather than
 * tearing down plugins and node views when the tab hides.
 */
export function acquireTabEditor(
  tabId: string,
  mindId: string,
  match: { doc: Y.Doc; readOnly: boolean; history: Y.UndoManager | null },
  build: () => { editor: Editor; host: MindEditorHost },
): { editor: Editor; host: MindEditorHost; reused: boolean } {
  followTabEnds();
  const key = keyOf(tabId, mindId);
  const existing = kept.get(key);
  if (
    existing &&
    !existing.editor.isDestroyed &&
    !existing.pendingDestroy &&
    existing.doc === match.doc &&
    existing.readOnly === match.readOnly &&
    existing.history === match.history
  ) {
    // Refresh LRU position.
    kept.delete(key);
    kept.set(key, existing);
    return { editor: existing.editor, host: existing.host, reused: true };
  }
  if (existing) {
    kept.delete(key);
    if (existing.mounted > 0) existing.pendingDestroy = true;
    else finishDestroy(existing);
  }
  const { editor, host } = build();
  (editor as KeepAliveEditor).keepAlive = true;
  hosts.set(editor, host);
  const entry: KeptEditor = {
    key,
    doc: match.doc,
    readOnly: match.readOnly,
    history: match.history,
    editor,
    host,
    mounted: 0,
    shown: 0,
    pendingDestroy: false,
  };
  kept.set(key, entry);
  byEditor.set(editor, entry);
  evictOverflow();
  return { editor, host, reused: false };
}

/** Tracks a mounted `MindEditorView` holding `editor` so LRU eviction and close wait until unmount. */
export function holdMountedTabEditor(
  tabId: string,
  mindId: string,
  editor: Editor,
  visible = true,
): () => void {
  const key = keyOf(tabId, mindId);
  const entry = kept.get(key);
  if (!entry || entry.editor !== editor) return () => undefined;
  entry.mounted += 1;
  if (visible) entry.shown += 1;
  return () => {
    entry.mounted = Math.max(0, entry.mounted - 1);
    if (visible) entry.shown = Math.max(0, entry.shown - 1);
    if (entry.mounted > 0) return;
    // Destroy after React finishes every sibling and child layout/passive unmount cleanup for
    // this editor so nothing touches `editor.view` after `editor.destroy()`.
    queueMicrotask(() => {
      if (entry.mounted > 0) return;
      if (entry.pendingDestroy) finishDestroy(entry);
      else evictOverflow();
    });
  };
}

/** Destroys a tab's kept editor immediately if hidden, or as soon as its mounted view unmounts. */
export function destroyTabEditor(tabId: string, mindId: string): void {
  const key = keyOf(tabId, mindId);
  const entry = kept.get(key);
  if (!entry) return;
  kept.delete(key);
  if (entry.mounted > 0) entry.pendingDestroy = true;
  else finishDestroy(entry);
}

/** Destroys every kept editor (for tests). */
export function resetTabEditors(): void {
  for (const entry of kept.values()) finishDestroy(entry);
  kept.clear();
}
