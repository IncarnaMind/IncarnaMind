/**
 * Single gated clipboard module for the renderer (#4059, D3).
 *
 * Every direct clipboard write in `src/renderer/src` routes through this module
 * (enforced by `tests/privacy/clipboardGate.test.ts`), so Note/Figure/Answer copy
 * actions always pass the shared `WallGate` and allowlist sanitizer.
 */
import type { Editor } from "@tiptap/core";
import { Fragment, type Node as ProseMirrorNode, Slice } from "@tiptap/pm/model";
import type * as Y from "yjs";
import type { CalculatedFigureAttributes, RetainedFigureAnalysis } from "../../core/api";
import { calculatedSources } from "../../shared/figureRuns";
import { withoutInertBrackets } from "../../shared/inertBrackets";
import { reportCopyNotice, takeCopyNotice } from "./editor/copyCitations";
import { isFigureWallBlocked } from "./editor/copySanitizer";
import { clearLastInternalCopy } from "./editor/lastInternalCopy";
import { setNoteHtml, shownHtml } from "./editor/noteClipboard";
import { wordFootnoteHtml } from "./editor/wordFootnoteMarks";
import { useNotices } from "./notices";
import { useAppStore } from "./store";
import { rendererWallGate } from "./walls";

export function canWriteClipboardText(): boolean {
  return typeof navigator !== "undefined" && typeof navigator.clipboard?.writeText === "function";
}

export async function writeClipboardText(text: string): Promise<void> {
  clearLastInternalCopy();
  if (!canWriteClipboardText()) throw new Error("Clipboard unavailable");
  await navigator.clipboard.writeText(text);
  clearLastInternalCopy();
}

export async function writeClipboardHtml(
  html: string,
  plainText: string,
  options: { fallbackToText?: boolean } = {},
): Promise<void> {
  clearLastInternalCopy();
  if (
    typeof ClipboardItem !== "undefined" &&
    typeof navigator !== "undefined" &&
    typeof navigator.clipboard?.write === "function"
  ) {
    try {
      await navigator.clipboard.write([
        new ClipboardItem({
          "text/html": new Blob([shownHtml(html)], { type: "text/html" }),
          "text/plain": new Blob([plainText], { type: "text/plain" }),
        }),
      ]);
      clearLastInternalCopy();
      return;
    } catch (error) {
      if (!options.fallbackToText) throw error;
    }
  } else if (!options.fallbackToText) {
    throw new Error("Clipboard unavailable");
  }
  await writeClipboardText(plainText);
}

/**
 * Writes a Note's HTML as a copy in its editor does (`setNoteHtml`). Only a copy event takes a
 * format of the app's own that a paste can read, so one is asked for; where none comes, the copy
 * goes as every other app reads it.
 */
export async function writeClipboardNote(
  noteHtml: string,
  plainText: string,
  options: { fallbackToText?: boolean } = {},
): Promise<void> {
  clearLastInternalCopy();
  const html = wordFootnoteHtml(noteHtml);
  if (html === "" || !copiedAsNote(html, plainText)) {
    await writeClipboardHtml(html, plainText, options);
  }
}

function copiedAsNote(html: string, plainText: string): boolean {
  if (typeof document === "undefined" || typeof document.execCommand !== "function") return false;
  let written = false;
  const write = (event: ClipboardEvent) => {
    if (!event.clipboardData) return;
    setNoteHtml(event.clipboardData, html);
    event.clipboardData.setData("text/plain", plainText);
    event.preventDefault();
    event.stopImmediatePropagation();
    written = true;
  };
  window.addEventListener("copy", write, { capture: true });
  try {
    return document.execCommand("copy") && written;
  } finally {
    window.removeEventListener("copy", write, { capture: true });
  }
}

export async function writeClipboardImage(blob: Blob): Promise<void> {
  clearLastInternalCopy();
  await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
  clearLastInternalCopy();
}

export function execClipboardEdit(edit: "copy" | "cut"): boolean {
  return document.execCommand(edit);
}

/**
 * Copies a calculated figure's formula when every source it rests on passes the shared
 * `WallGate` (with a loaded Library), or falls back to the figure's visible `shown`
 * value when any source is walled or Library state is unavailable (#4059, D3).
 */
export async function copyCalculatedFormula(
  attributes: CalculatedFigureAttributes,
  doc: Y.Doc | null,
  mindId: string | null,
): Promise<void> {
  const state = useAppStore.getState();
  const library = state.library ?? null;
  const libraryLoaded = library !== null;
  const folderId =
    mindId !== null ? (state.minds?.find((each) => each.id === mindId)?.folderId ?? null) : null;
  const gate = rendererWallGate(library, state.documents, folderId);

  const runsById = new Map<string, RetainedFigureAnalysis>();
  if (doc && attributes.figure.analysis) {
    try {
      const analysis = calculatedSources(attributes, doc).analysis;
      if (analysis) runsById.set(analysis.id, analysis);
    } catch {
      // Missing or unreadable run fails closed inside `isFigureWallBlocked`.
    }
  }

  const blocked = isFigureWallBlocked(attributes, runsById, gate, libraryLoaded);
  const text = blocked
    ? attributes.figure.shown
    : attributes.figure.workbook
      ? `=${attributes.figure.workbook.cell.formula}`
      : attributes.figure.formula;

  await writeClipboardText(text);
  useNotices.getState().confirm("info.copied");
}

/**
 * Copies an editor node (such as an Answer block) through the editor's own `CopyCitations`
 * allowlist sanitizer and wall gate, never raw `node.textContent` (#4059, D3).
 */
export async function copyEditorNode(editor: Editor, node: ProseMirrorNode): Promise<void> {
  const { dom, text } = editor.view.serializeForClipboard(new Slice(Fragment.from(node), 0, 0));
  for (const run of dom.querySelectorAll(".citation-glue")) run.replaceWith(...run.childNodes);
  const noticed = takeCopyNotice(dom);
  const html = withoutInertBrackets(dom.innerHTML);
  const plain = html === "" ? "" : withoutInertBrackets(text.trim());
  await writeClipboardNote(html, plain, { fallbackToText: true });
  if (noticed) reportCopyNotice();
}
