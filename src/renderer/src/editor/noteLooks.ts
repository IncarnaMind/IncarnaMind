import type { Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { useSyncExternalStore } from "react";

export interface Looks {
  places: readonly number[];
  /** The document they were counted in. */
  doc: ProseMirrorNode;
  recount(): void;
}

const byEditor = new WeakMap<Editor, Looks>();
const listeners = new Set<() => void>();

/** The places of a Note its check card's "need a look" row counts, as last counted (`healthCache.ts`). */
export function setLooks(editor: Editor, looks: Looks): void {
  byEditor.set(editor, looks);
  for (const listener of [...listeners]) listener();
}

/** Those places now: counted again at once, where the count waits for a pause in the writing. */
export function looksOf(editor: Editor): readonly number[] {
  const looks = byEditor.get(editor);
  if (looks && looks.doc !== editor.state.doc) looks.recount();
  return byEditor.get(editor)?.places ?? [];
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export const useLooks = (editor: Editor): Looks | undefined =>
  useSyncExternalStore(subscribe, () => byEditor.get(editor));
