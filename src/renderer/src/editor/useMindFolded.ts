import type { Editor } from "@tiptap/react";
import { type RefObject, useEffect, useState } from "react";
import { mindColumnWidth, mindFolded } from "../mindColumn";
import { setClaimInline } from "./claimChecks";

/**
 * Whether the Mind's column has folded its margins below 760px, keeping `foldedNow` and the
 * editor's inline claim decoration in step with the layout width (not a spring-scaled rect).
 */
export function useMindFolded(editor: Editor, foldedNow: RefObject<boolean>): boolean {
  const [folded, setFolded] = useState(() => {
    const column = editor.view.dom.closest(".mind-column");
    const initial = column ? mindFolded(mindColumnWidth(column)) : false;
    foldedNow.current = initial;
    return initial;
  });
  useEffect(() => {
    foldedNow.current = folded;
  }, [folded, foldedNow]);

  useEffect(() => {
    const column = editor.view.dom.closest(".mind-column");
    if (!column) return;
    let lastFolded = foldedNow.current;
    if (!editor.isDestroyed) setClaimInline(editor.view, lastFolded);
    const measure = () => {
      const next = mindFolded(mindColumnWidth(column));
      if (next === lastFolded) return;
      lastFolded = next;
      // Before the transaction below, which measures the marks: they must be placed for this fold.
      foldedNow.current = next;
      setFolded(next);
      if (!editor.isDestroyed) setClaimInline(editor.view, next);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(column);
    return () => observer.disconnect();
  }, [editor, foldedNow]);

  return folded;
}
