import type { Editor } from "@tiptap/core";
import { useLayoutEffect } from "react";

type KeepAliveEditor = Editor & { keepAlive?: boolean };

/**
 * Keeps `@tiptap/react`'s `EditorContent.componentWillUnmount` from calling
 * `editor.view.setProps({ nodeViews: {} })` right before `useEditor` destroys the editor,
 * which otherwise rebuilds the ProseMirror DOM only to discard it.
 */
export function useFastEditorUnmount(editor: Editor | null): void {
  useLayoutEffect(() => {
    if (!editor) return;
    (editor as KeepAliveEditor).keepAlive = false;
    return () => {
      if (!editor.isDestroyed) (editor as KeepAliveEditor).keepAlive = true;
    };
  }, [editor]);
}
