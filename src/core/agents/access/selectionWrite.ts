import type * as Y from "yjs";
import type { NoteReviseProposal } from "../../api";
import type { SelectedInBlock } from "../askedChecks";
import type { AskedChange, Say } from "../noteWritePlace";
import { invalidNoteWrite, refusedChangeProblem } from "../noteWriteRefusal";
import {
  ChangeRefused,
  HeldParagraph,
  type NamedChange,
  type NamedNote,
  type NamedOptions,
  type NamedWords,
  namedNote,
} from "../proposals";
import { AgentRefusedError } from "../refusals";
import { type OwnProposals, withReviseTarget } from "../reviseProposal";
import {
  elementAndAncestorProposals,
  indexByBlockId,
  planSelectionRevise,
  targetedSelectionEntries,
  touchedProposalsBySelection,
} from "../selectionRevise";
import type { NoteVisuals } from "../visuals";
import { askedChangeApplies, rowsSaid } from "./changeParse";

const MINIMAL_WORDS: NamedWords = {
  waiting: "",
  busy: "",
  leftOut: "",
  leftOutMany: "",
  leftOutChosen: "",
  table: () => "",
  citation: () => null,
};

/** Whether a `propose_changes` call may apply immediately, staying waiting when revising a selected proposal. */
export function isImmediateWrite(
  deps: { mindBlocks<R>(mindId: string, look: (blocks: Y.XmlFragment) => R): R },
  mindId: string,
  reviseTarget: NoteReviseProposal | null,
  own: boolean,
  hasGrant: boolean,
  selection: readonly SelectedInBlock[] | null | undefined,
  asked: readonly AskedChange[],
): boolean {
  if (reviseTarget || (!own && hasGrant)) return false;
  if (!own || !selection?.length || !asked.some((change) => change.kind !== "add")) return true;
  return !deps.mindBlocks(mindId, (blocks) => {
    const touched = touchedProposalsBySelection(blocks, selection);
    if (touched.size === 0) return false;
    const byId = indexByBlockId(blocks);
    const byName = new Map(
      namedNote(blocks, MINIMAL_WORDS, { title: true }).paragraphs.map((p) => [p.name, p]),
    );
    return asked.some((change) => {
      if (change.kind === "add") return false;
      const paragraph = byName.get(change.name);
      if (paragraph?.held !== "waiting") return false;
      const element = byId.get(paragraph.blockId);
      return (
        element !== undefined &&
        elementAndAncestorProposals(element).some((ref) => touched.get(ref.id) === ref.request)
      );
    });
  });
}

/** Resolves `askedHere`, `overOwn` guard, and any selection-scoped revision for `propose_changes`. */
export function resolveWriteScope(
  blocks: Y.XmlFragment,
  mode: "core-accept" | "editor-stage" | "held" | "standard",
  reviseTarget: NoteReviseProposal | null,
  front: { selection: readonly SelectedInBlock[] | null } | null,
  selection: readonly SelectedInBlock[] | null | undefined,
  note: NamedNote,
  placed: readonly NamedChange[],
  requestOwn: Set<string>,
  words: NamedWords,
  naming: NamedOptions,
  t: Say,
): {
  askedHere: boolean;
  revisesSelection: boolean;
  writeNote: NamedNote;
  writePlaced: readonly NamedChange[];
  writeOwn: OwnProposals | undefined;
} {
  const sel =
    mode === "standard" && reviseTarget === null
      ? planSelectionRevise(blocks, selection, note, placed, words, naming)
      : null;
  const askedHere =
    mode === "standard" &&
    reviseTarget === null &&
    sel === null &&
    askedChangeApplies(front, placed, note, blocks, requestOwn);
  const overOwn =
    mode !== "standard" || askedHere || reviseTarget !== null
      ? []
      : placed.flatMap((change) =>
          change.kind === "add" || note.paragraphs[change.at]?.yours === undefined
            ? []
            : [note.paragraphs[change.at]?.name ?? ""],
        );
  if (overOwn[0] !== undefined) {
    throw new AgentRefusedError(
      "waiting",
      t("agents.propose.ownOutsideSelection", { paragraph: overOwn[0] }),
    );
  }
  const writeOwn =
    sel !== null
      ? sel.own
      : askedHere || reviseTarget !== null
        ? withReviseTarget(requestOwn, reviseTarget)
        : undefined;
  return {
    askedHere,
    revisesSelection: sel !== null,
    writeNote: sel?.note ?? note,
    writePlaced: sel?.placed ?? placed,
    writeOwn,
  };
}

/** Runs a standard write through `editOwnMind` when revising a waiting change, so Undo reverts it. */
export function writeStandard<T>(
  deps: {
    mindBlocks<R>(mindId: string, look: (blocks: Y.XmlFragment) => R): R;
    editMind<R>(mindId: string, edit: (blocks: Y.XmlFragment) => R): R;
    editOwnMind<R>(
      mindId: string,
      edit: (blocks: Y.XmlFragment) => R,
    ): { value: R; step: string | null };
  },
  mindId: string,
  reviseTarget: NoteReviseProposal | null,
  selection: readonly SelectedInBlock[] | null | undefined,
  place: (blocks: Y.XmlFragment) => { note: NamedNote; placed: readonly NamedChange[] },
  run: (blocks: Y.XmlFragment) => T,
): { value: T; step: string | null } {
  const undoable =
    reviseTarget !== null ||
    (Boolean(selection?.length) &&
      deps.mindBlocks(mindId, (blocks) => {
        const { note, placed } = place(blocks);
        return targetedSelectionEntries(blocks, selection, note, placed).size > 0;
      }));
  return undoable
    ? deps.editOwnMind(mindId, run)
    : { value: deps.editMind(mindId, run), step: null };
}

/** Maps a `ChangeRefused` or `HeldParagraph` from `proposeNamed` to the tool's refusal error. */
export function mapWriteError(error: unknown, visuals: NoteVisuals, t: Say): never {
  if (error instanceof ChangeRefused) {
    const line = error.left ? visuals.line(error.left) : "";
    const { rows } = error.values;
    throw invalidNoteWrite(t, refusedChangeProblem(error.key), error.key, {
      ...error.values,
      command: t("question.context.include"),
      ...(typeof rows === "number" && { rows: rowsSaid(rows, t) }),
      name: error.paragraph,
      line,
    });
  }
  if (!(error instanceof HeldParagraph)) throw error;
  throw new AgentRefusedError(
    "waiting",
    t(error.held === "busy" ? "agents.problem.busy" : "agents.problem.waiting", {
      paragraph: error.paragraph.name,
    }),
  );
}
