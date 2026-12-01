import type { Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { EditorState } from "@tiptap/pm/state";
import { useEditorState } from "@tiptap/react";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import { useContext, useEffect, useMemo, useState } from "react";
import * as Y from "yjs";
import {
  CITATION_NODE,
  type CitationAttributes,
  type FigureScheduleRow,
  MIND_SIGN_OFFS_FIELD,
  type SignOffNow,
  type SignOffTarget,
} from "../../../core/api";
import { partCitations } from "../../../shared/claimParts";
import { fingerprintOfMind } from "../../../shared/mindState";
import {
  addSignOff,
  checkedByMe,
  citationElementId,
  citationSignOffBasis,
  comparisonCellContent,
  comparisonCellSignOff,
  comparisonCellTarget,
  figureSignOffBasis,
  figureSignOffSources,
  removeSignOff,
  type SignOffRecord,
  signOffNow,
  signOffOn,
  signOffShown,
  signOffsOf,
  versionsOf,
} from "../../../shared/signOffs";
import { useFigureRows } from "../figureRows";
import { translateNow } from "../i18n";
import type { WordsInLine } from "../lineNames";
import { useAppStore } from "../store";
import { type Undoable, useUndo } from "../undo";
import { sentenceAround } from "./citationSentence";
import { claimSpansIn } from "./claimChecks";
import { asOneStep, offerEditorUndo, undoStackOf } from "./editorUndo";
import { FigureRowsContext, MindIdContext, SignOffsContext } from "./mindContext";
import { mindEditor } from "./openEditors";

/** Who a mark is by: Settings' name for them, and their person id. */
export interface Signer {
  name: string;
  personId: string;
}

let madePersonId: string | null = null;

/**
 * The User as their marks name them. Their person id is made the first time they need one and
 * kept with their settings, so it is the same on every device they use.
 */
export function currentSigner(): Signer | null {
  const { settings, updateSettings, reportError } = useAppStore.getState();
  if (!settings) return null;
  let personId = settings.user.personId ?? madePersonId;
  if (personId === null) {
    personId = crypto.randomUUID();
    madePersonId = personId;
  }
  if (settings.user.personId === null) updateSettings({ user: { personId } }).catch(reportError);
  return { name: settings.author, personId };
}

export const personIdNow = (): string | null =>
  useAppStore.getState().settings?.user.personId ?? madePersonId;

/** The User's person id, or null before their first mark. */
export function usePersonId(): string | null {
  return useAppStore((state) => state.settings?.user.personId ?? madePersonId);
}

/** The Note's own document the editor is bound to. */
export const noteDocOf = (editor: Editor): Y.Doc | null =>
  ySyncPluginKey.getState(editor.state)?.type?.doc ?? null;

/** The Note's standing marks, kept up to date as they change. */
export function useSignOffs(doc: Y.Doc | null): readonly SignOffRecord[] {
  const [records, setRecords] = useState<readonly SignOffRecord[]>(() =>
    doc ? signOffsOf(doc) : [],
  );
  useEffect(() => {
    if (!doc) {
      setRecords([]);
      return;
    }
    const map = doc.getMap(MIND_SIGN_OFFS_FIELD);
    const read = () => setRecords(signOffsOf(doc));
    read();
    map.observe(read);
    return () => map.unobserve(read);
  }, [doc]);
  return records;
}

/** The mark a comparison cell shows now, against its Answer as `cell` has it; null when no one marked it. */
export function useComparisonCellSignOff(
  tableId: string,
  documentId: string,
  questionId: string,
  cell: ProseMirrorNode | null,
): SignOffNow | null {
  const records = useContext(SignOffsContext);
  const personId = usePersonId();
  const versions = useDocumentVersions();
  return cell
    ? comparisonCellSignOff(
        records,
        comparisonCellTarget(tableId, documentId, questionId),
        comparisonCellContent(cell.toJSON()),
        versions,
        personId,
      )
    : null;
}

/** Each live Document's version now, by id: a source quoted at an older one has changed. */
export function useDocumentVersions(): ReadonlyMap<string, string> {
  const documents = useAppStore((state) => state.documents);
  return useMemo(() => new Map(documents.map((each) => [each.id, each.contentHash])), [documents]);
}

export function partCitationOwner(state: EditorState, id: string) {
  for (const claim of claimSpansIn(state))
    for (const part of claim.check.parts ?? [])
      for (const citation of partCitations(part))
        if ("id" in citation && citation.id === id)
          return { citation, sentence: claim.sentence.text };
  return null;
}

const citationBasisAt = (doc: ProseMirrorNode, pos: number, attributes: CitationAttributes) =>
  citationSignOffBasis(sentenceAround(doc, pos)?.text ?? "", attributes);

/** The mark on the Citation at `pos` as it shows now, or null when no one marked it. */
export function citationSignOff(
  records: readonly SignOffRecord[],
  state: EditorState,
  pos: number | string,
  attributes: CitationAttributes,
  versions: ReadonlyMap<string, string>,
  personId: string | null,
): SignOffNow | null {
  if (typeof pos === "string") {
    if (!records.some((record) => record.target.kind === "citation" && record.target.id === pos))
      return null;
    const owner = partCitationOwner(state, pos);
    return owner ? partSignOff(records, owner.sentence, owner.citation, versions, personId) : null;
  }
  if (typeof attributes.id !== "string") return null;
  const record = signOffOn(records, { kind: "citation", id: attributes.id }, personId);
  return record
    ? signOffNow(
        signOffShown(record, citationBasisAt(state.doc, pos, attributes), [attributes], versions),
        personId,
      )
    : null;
}

/** The mark on a Citation a check's part found in `sentence`, as it shows now. */
function partSignOff(
  records: readonly SignOffRecord[],
  sentence: string,
  cited: CitationAttributes,
  versions: ReadonlyMap<string, string>,
  personId: string | null,
): SignOffNow | null {
  if (typeof cited.id !== "string") return null;
  const record = signOffOn(records, { kind: "citation", id: cited.id }, personId);
  return record
    ? signOffNow(
        signOffShown(record, citationSignOffBasis(sentence, cited), [cited], versions),
        personId,
      )
    : null;
}

/**
 * A calculated figure's mark, as its row in the Note's schedule has it: the core reads what the
 * figure was checked against. Null until the schedule is of the text as it is.
 */
export function calculatedFigureSignOff(
  rows: readonly FigureScheduleRow[] | null,
  figureId: string,
): FigureMark | null {
  const row = rows?.find((each) => each.id === figureId);
  return row ? figureMarkOf(row) : null;
}

/** How many of the Note's items the User checked, and how many changed since they did. */
export function signOffCounts(
  state: EditorState,
  records: readonly SignOffRecord[],
  rows: readonly FigureScheduleRow[] | null,
  versions: ReadonlyMap<string, string>,
  personId: string | null,
): { checked: number; changed: number } {
  let checked = 0;
  let changed = 0;
  const count = (now: SignOffNow | null) => {
    if (!now?.mine) return;
    if (now.state === "checked") checked++;
    else changed++;
  };
  const seen = new Set<string>();
  if (records.some((record) => record.target.kind === "citation")) {
    state.doc.descendants((node, pos) => {
      if (node.type.name !== CITATION_NODE) return;
      const attributes = node.attrs as CitationAttributes;
      if (typeof attributes.id === "string") {
        if (seen.has(attributes.id)) return;
        seen.add(attributes.id);
      }
      count(citationSignOff(records, state, pos, attributes, versions, personId));
    });
    // Each part's Citation is read with the sentence it is of, here at hand: looking its owner up
    // again for each one would read every check once per Citation (#3943).
    for (const claim of claimSpansIn(state))
      for (const part of claim.check.parts ?? [])
        for (const citation of partCitations(part)) {
          if (!("id" in citation) || typeof citation.id !== "string" || seen.has(citation.id))
            continue;
          seen.add(citation.id);
          count(partSignOff(records, claim.sentence.text, citation, versions, personId));
        }
  }
  for (const row of rows ?? []) count(row.signOff);
  return { checked, changed };
}

/** The Note's counts of the User's own checks, kept up to date as the text and the marks change. */
export function useSignOffCounts(editor: Editor): { checked: number; changed: number } {
  const mindId = useContext(MindIdContext);
  const records = useContext(SignOffsContext);
  const contextRows = useContext(FigureRowsContext);
  const storeRows = useFigureRows((state) => (mindId ? (state.byMind[mindId] ?? null) : null));
  const rows = contextRows ?? storeRows;
  const personId = usePersonId();
  const versions = useDocumentVersions();
  return useEditorState({
    editor,
    selector: ({ editor: current }) =>
      signOffCounts(current.state, records, rows, versions, personId),
    equalityFn: (a, b) => a?.checked === b?.checked && a?.changed === b?.changed,
  });
}

/** The live Documents' versions now, by id. */
export const liveVersions = (): ReadonlyMap<string, string> =>
  new Map(useAppStore.getState().documents.map((each) => [each.id, each.contentHash]));

/** A mark made now: on what it rests on now, and its sources' versions now. */
export const markBy = (
  target: SignOffTarget,
  contentHash: string,
  sources: readonly { documentId?: string | null }[],
  signer: Signer,
): SignOffRecord => ({
  id: crypto.randomUUID(),
  target,
  at: new Date().toISOString(),
  contentHash,
  deletedAt: null,
  name: signer.name,
  personId: signer.personId,
  versions: versionsOf(sources, liveVersions()),
});

/** Makes `change` to the Note's marks one step of the note's Undo, with its line. */
export function inEditor(editor: Editor, change: (doc: Y.Doc) => void, said: WordsInLine): void {
  const doc = noteDocOf(editor);
  if (!doc || !editor.isEditable) return;
  undoStackOf(editor)?.addToScope(doc.getMap(MIND_SIGN_OFFS_FIELD));
  asOneStep(editor, () => doc.transact(() => change(doc), ySyncPluginKey));
  offerEditorUndo(editor, said);
}

/**
 * Makes `change` in the Note's editor when it is open, so its ⌘Z takes it back with its other
 * edits; else in `copy`, the schedule's copy of the Note the core keeps in step, with an Undo of
 * its own, which it returns for the schedule to withdraw when it closes.
 */
function inNote(
  mindId: string,
  copy: Y.Doc | null,
  change: (doc: Y.Doc) => void,
  said: WordsInLine,
): Undoable | null {
  const editor = mindEditor(mindId);
  if (editor && noteDocOf(editor)) {
    if (!editor.isEditable) throw new Error(translateNow("figures.changed"));
    inEditor(editor, change, said);
    return null;
  }
  if (!copy) return null;
  const origin = { signOffs: mindId };
  const steps = new Y.UndoManager(copy.getMap(MIND_SIGN_OFFS_FIELD), {
    trackedOrigins: new Set([origin]),
  });
  copy.transact(() => change(copy), origin);
  const undoable: Undoable = {
    said,
    undo: async () => {
      steps.undo();
    },
    redo: async () => {
      steps.redo();
    },
  };
  useUndo.getState().push(undoable);
  return undoable;
}

/**
 * "Checked by me" on the Citation at `pos`: marks it, giving it an id of its own first, or takes
 * the User's mark off. A mark that changed since is marked again, as checked now.
 */
/** The id a Citation's element goes by in every version of the Note (`citationElementId`). */
function elementIdOf(editor: Editor, node: ProseMirrorNode): string | null {
  const mapping = ySyncPluginKey.getState(editor.state)?.binding?.mapping;
  if (!mapping) return null;
  for (const [type, mapped] of mapping)
    if (mapped === node && type instanceof Y.XmlElement) return citationElementId(type);
  return null;
}

export function toggleCitationSignOff(editor: Editor, pos: number | string, signer: Signer): void {
  if (!editor.isEditable) return;
  const doc = noteDocOf(editor);
  if (!doc) return;
  const owner = typeof pos === "string" ? partCitationOwner(editor.state, pos) : null;
  const node = typeof pos === "number" ? editor.state.doc.nodeAt(pos) : null;
  if (!owner && node?.type.name !== CITATION_NODE) return;
  const attributes = owner?.citation ?? (node?.attrs as CitationAttributes);
  const now = citationSignOff(
    signOffsOf(doc),
    editor.state,
    pos,
    attributes,
    liveVersions(),
    signer.personId,
  );
  const id =
    typeof pos === "string"
      ? pos
      : typeof attributes.id === "string"
        ? attributes.id
        : ((node && elementIdOf(editor, node)) ?? crypto.randomUUID());
  const target: SignOffTarget = { kind: "citation", id };
  const off = checkedByMe(now);
  const basis = owner
    ? citationSignOffBasis(owner.sentence, attributes)
    : typeof pos === "number"
      ? citationBasisAt(editor.state.doc, pos, attributes)
      : "";
  inEditor(
    editor,
    (note) => {
      if (typeof pos === "number" && attributes.id !== id)
        editor.view.dispatch(editor.state.tr.setNodeMarkup(pos, undefined, { ...attributes, id }));
      removeSignOff(note, target, new Date().toISOString(), signer.personId);
      if (!off) addSignOff(note, markBy(target, basis, [attributes], signer));
    },
    (t) => t(off ? "signOff.removed" : "signOff.added"),
  );
}

/**
 * One "Checked by me" for a whole check card (#2869): marks each of its Citations the User hasn't
 * checked as it is now, as pressing each did, or, `off`, takes their marks off; one step of Undo.
 */
export function setCitationSignOffs(
  editor: Editor,
  ids: readonly string[],
  off: boolean,
  signer: Signer,
): void {
  const doc = noteDocOf(editor);
  if (!doc || !editor.isEditable) return;
  const records = signOffsOf(doc);
  const versions = liveVersions();
  const chosen = ids.flatMap((id) => {
    const owner = partCitationOwner(editor.state, id);
    if (!owner) return [];
    const now = citationSignOff(
      records,
      editor.state,
      id,
      owner.citation,
      versions,
      signer.personId,
    );
    if (off ? now?.mine !== true : checkedByMe(now)) return [];
    return [{ id, owner, mine: now?.mine === true }];
  });
  if (chosen.length === 0) return;
  const count = chosen.length;
  inEditor(
    editor,
    (note) => {
      const at = new Date().toISOString();
      for (const { id, owner, mine } of chosen) {
        const target: SignOffTarget = { kind: "citation", id };
        if (mine) removeSignOff(note, target, at, signer.personId);
        if (!off)
          addSignOff(
            note,
            markBy(
              target,
              citationSignOffBasis(owner.sentence, owner.citation),
              [owner.citation],
              signer,
            ),
          );
      }
    },
    (t) =>
      count === 1
        ? t(off ? "signOff.removed" : "signOff.added")
        : t(off ? "signOff.removedCount" : "signOff.addedCount", { count }),
  );
}

/** A figure to mark: its id, what its mark rests on now, the Citations it rests on, and its mark. */
export interface FigureMark {
  id: string;
  basis: string;
  sources: readonly { documentId?: string | null }[];
  now: SignOffNow | null;
}

export const figureMarkOf = (row: FigureScheduleRow): FigureMark => ({
  id: row.id,
  basis: figureSignOffBasis(row),
  sources: figureSignOffSources(row),
  now: row.signOff,
});

/**
 * "Checked by me" on figures: marks each one the User hasn't checked as it is now, or, `off`,
 * takes their marks off. With the `basis` of the schedule the figures came from, refused once
 * the Note moved on, so a mark never lands on a figure that has changed since.
 */
export function setFigureSignOffs(
  note: { mindId: string; basis: string | null; copy: Y.Doc | null },
  figures: readonly FigureMark[],
  off: boolean,
  signer: Signer,
): Undoable | null {
  const chosen = figures.filter((figure) =>
    off ? figure.now?.mine === true : !checkedByMe(figure.now),
  );
  if (chosen.length === 0) return null;
  const shown = mindEditor(note.mindId);
  const doc = (shown && noteDocOf(shown)) ?? note.copy;
  if (!doc || (note.basis !== null && fingerprintOfMind(doc) !== note.basis))
    throw new Error(translateNow("figures.changed"));
  const count = chosen.length;
  return inNote(
    note.mindId,
    note.copy,
    (marks) => {
      const at = new Date().toISOString();
      for (const figure of chosen) {
        if (figure.now?.mine) removeSignOff(marks, figure.now.target, at, signer.personId);
        if (!off)
          addSignOff(
            marks,
            markBy({ kind: "figure", id: figure.id }, figure.basis, figure.sources, signer),
          );
      }
    },
    (t) =>
      count === 1
        ? t(off ? "signOff.removed" : "signOff.added")
        : t(off ? "signOff.removedCount" : "signOff.addedCount", { count }),
  );
}
