import { type RefObject, useEffect } from "react";
import { whenMindEditor } from "./editor/openEditors";
import { useAppStore } from "./store";
import { linksIn, useWebPages } from "./webPages";

/** What was copied, to paste again once its clipboard event is over. */
function kept(data: DataTransfer): DataTransfer {
  const copy = new DataTransfer();
  for (const type of data.types) if (type !== "Files") copy.setData(type, data.getData(type));
  for (const file of data.files) copy.items.add(file);
  return copy;
}

async function startNoteWith(data: DataTransfer): Promise<void> {
  const mindId = await useAppStore.getState().createMind({ titled: true });
  const editor = mindId && (await whenMindEditor(mindId, null));
  if (!editor) return;
  editor.view.focus();
  editor.view.dom.dispatchEvent(
    new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
  );
}

/**
 * Text pasted on a page with nothing to type in starts a Note with it; links are saved as web
 * pages, as on All. Nothing happens while a field, a menu or a dialog has the keys.
 */
export function usePasteStartsNote(page: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    let starting = false;
    const onPaste = (event: ClipboardEvent) => {
      const { target, clipboardData } = event;
      if (event.defaultPrevented || starting || !clipboardData) return;
      if (!(target instanceof HTMLElement)) return;
      if (target !== document.body && !page.current?.contains(target)) return;
      if (target.isContentEditable || target.closest("input, textarea")) return;
      if (document.querySelector("dialog[open], :popover-open:not([inert])")) return;
      const addresses = linksIn(clipboardData);
      if (addresses.length > 0) {
        event.preventDefault();
        void useWebPages.getState().add(addresses, null);
        return;
      }
      if (clipboardData.files.length > 0 && !clipboardData.getData("text/html")) return;
      if (clipboardData.getData("text/plain").trim() === "") return;
      event.preventDefault();
      starting = true;
      startNoteWith(kept(clipboardData))
        .catch(useAppStore.getState().reportError)
        .finally(() => {
          starting = false;
        });
    };
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
  }, [page]);
}
