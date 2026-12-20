import type { Editor } from "@tiptap/core";
import { NodeSelection } from "@tiptap/pm/state";
import { useMemo } from "react";
import { create } from "zustand";
import { CITATION_NODE, type CitedDocument, type Mind, type NoteCitations } from "../../core/api";
import { isListedMind } from "../../shared/listedMinds";
import { core } from "./core";
import { findBlock } from "./editor/blockCommands";
import { noteShowing } from "./editor/noteKeymap";
import { cursorAtBlock } from "./editor/notePlace";
import { openTabAt } from "./editor/noteTabs";
import { languageNow } from "./i18n";
import { useInfo } from "./info";
import type { WordsInLine } from "./lineNames";
import { formatCount } from "./linkedFolders";
import type { ObjectRef, Translate } from "./objects";
import { useAppStore } from "./store";
import type { Undoable } from "./undo";

/** Which Notes cite which Documents (#345), as the core reads them, by Note. */
export const useCitedIn = create<{ byNote: ReadonlyMap<string, readonly CitedDocument[]> }>(() => ({
  byNote: new Map(),
}));

/** Notes the core has told about since this window started: newer than any list read before. */
const heard = new Set<string>();

function take(notes: readonly NoteCitations[], skip?: ReadonlySet<string>): void {
  const byNote = new Map(useCitedIn.getState().byNote);
  for (const { mindId, cited } of notes) {
    if (skip?.has(mindId)) continue;
    if (cited.length > 0) byNote.set(mindId, cited);
    else byNote.delete(mindId);
  }
  useCitedIn.setState({ byNote });
}

/** Reads them in the background: Get info and the delete line show them once read. */
export function loadCitedIn(): void {
  core
    .listCitedIn()
    .then((notes) => take(notes, heard))
    .catch((error: unknown) =>
      console.error("Couldn't read which Notes cite each Document.", error),
    );
}

core.on("citations.changed", ({ notes }) => {
  for (const { mindId } of notes) heard.add(mindId);
  take(notes);
});

export interface CitingNote {
  mind: Mind;
  /** The Block of the Note's first Citation of the Document. */
  blockId: string;
}

/** The listed Notes not deleted that cite any of these Documents, each once, in the order of `minds`. */
export function notesCiting(
  documentIds: ReadonlySet<string>,
  minds: readonly Mind[],
  byNote: ReadonlyMap<string, readonly CitedDocument[]>,
  excludeMindIds?: ReadonlySet<string>,
): CitingNote[] {
  const found: CitingNote[] = [];
  for (const mind of minds) {
    if (!isListedMind(mind) || excludeMindIds?.has(mind.id)) continue;
    const place = byNote.get(mind.id)?.find((each) => documentIds.has(each.documentId));
    if (place) found.push({ mind, blockId: place.blockId });
  }
  return found;
}

export function citingNotesNow(
  documentIds: readonly string[],
  excludeMindIds?: ReadonlySet<string>,
): CitingNote[] {
  return notesCiting(
    new Set(documentIds),
    useAppStore.getState().minds,
    useCitedIn.getState().byNote,
    excludeMindIds,
  );
}

/** How many Notes cite the Documents being deleted, for the line that says so; null when none do. */
export function citedInWords(
  documentIds: readonly string[],
  excludeMindIds?: ReadonlySet<string>,
): ((t: Translate) => string) | null {
  const count = citingNotesNow(documentIds, excludeMindIds).length;
  if (count === 0) return null;
  const one = count === 1;
  const key =
    documentIds.length > 1
      ? one
        ? "object.citedIn.several.one"
        : "object.citedIn.several"
      : one
        ? "object.citedIn.one"
        : "object.citedIn";
  return (t) => t(key, { count: formatCount(count, languageNow()) });
}

/** Appends how many Notes cite these Documents to a delete line when any do. */
export function withCitedIn(
  said: WordsInLine,
  documentIds: readonly string[],
  excludeMindIds?: ReadonlySet<string>,
): WordsInLine {
  const cited = citedInWords(documentIds, excludeMindIds);
  return cited
    ? (t, cut) => t("object.withCitedIn", { said: said(t, cut), cited: cited(t) })
    : said;
}

/** Appends citing Notes to a mixed selection's delete line, ignoring Notes deleted in the same step. */
export function withCitedInSelection(said: WordsInLine, items: readonly ObjectRef[]): WordsInLine {
  const liveDocs = new Set(useAppStore.getState().documents.map((each) => each.id));
  const documentIds = items.flatMap((each) =>
    each.kind === "document" && liveDocs.has(each.id) ? [each.id] : [],
  );
  const deletedMinds = new Set(items.flatMap((each) => (each.kind === "mind" ? [each.id] : [])));
  return withCitedIn(said, documentIds, deletedMinds);
}

/** Sets a Document delete step's Undo line, naming a kept file on disk and citing Notes (#345). */
export function describeDocumentDelete(
  change: Undoable,
  documentIds: readonly string[],
  shown: string,
  keptInFolder: string | null,
): void {
  const cited = citedInWords(documentIds);
  if (documentIds.length === 1 && keptInFolder) {
    change.said = (t) =>
      cited
        ? t("object.removed.keepsFile.cited", {
            name: shown,
            folder: keptInFolder,
            cited: cited(t),
          })
        : t("object.removed.keepsFile", { name: shown, folder: keptInFolder });
  } else if (cited) {
    change.said = withCitedIn(change.said, documentIds);
  }
}

export function useNotesCiting(documentId: string): CitingNote[] {
  const minds = useAppStore((state) => state.minds);
  const byNote = useCitedIn((state) => state.byNote);
  return useMemo(
    () => notesCiting(new Set([documentId]), minds, byNote),
    [documentId, minds, byNote],
  );
}

/** Selects the Block's first Citation of the Document, scrolled into view; false when it has none. */
export function selectCitation(editor: Editor, blockId: string, documentId: string): boolean {
  const block = findBlock(editor.state.doc, blockId);
  if (!block) return false;
  let at: number | null = null;
  block.node.descendants((node, pos) => {
    if (at !== null) return false;
    if (node.type.name === CITATION_NODE && node.attrs.documentId === documentId)
      at = block.pos + 1 + pos;
    return at === null;
  });
  if (at === null) return false;
  openTabAt(editor, at);
  const { state, view } = editor;
  view.dispatch(state.tr.setSelection(NodeSelection.create(state.doc, at)).scrollIntoView());
  view.focus();
  return true;
}

/** Selects the Block's Citation of the Document, or the Block itself (such as a leaf chart atom). */
export function focusCitationInBlock(editor: Editor, blockId: string, documentId: string): boolean {
  if (selectCitation(editor, blockId, documentId)) return true;
  const block = findBlock(editor.state.doc, blockId);
  if (!block) return false;
  openTabAt(editor, block.pos);
  if (block.node.isAtom && NodeSelection.isSelectable(block.node)) {
    const { state, view } = editor;
    view.dispatch(
      state.tr.setSelection(NodeSelection.create(state.doc, block.pos)).scrollIntoView(),
    );
    view.focus();
    return true;
  }
  return cursorAtBlock(editor, blockId);
}

/** Opens the Note at its first Citation of the Document: at its Block when the Citation is in a chart. */
export async function openAtCitation(note: CitingNote, documentId: string): Promise<void> {
  useInfo.getState().close();
  useAppStore.getState().openMind(note.mind.id);
  const editor = await noteShowing(note.blockId, note.mind.id);
  if (editor) focusCitationInBlock(editor, note.blockId, documentId);
}
