import type { CheckItemState, Mind } from "../../core/api";
import type { NoteHealth } from "./editor/healthCounts";
import { allOutdated } from "./notCheckedWords";
import type { NoteState } from "./noteState";

export interface HomeNote {
  mind: Mind;
  health: NoteHealth;
  /** The shared reading's state: readiness is the badge's, not a count of Home's own. */
  state?: NoteState | null;
  busy?: boolean;
  problem?: boolean;
}

/** A file handed over or added to be checked, its check kept with it (#4170). */
export interface HomeFile {
  documentId: string;
  name: string;
  /** Its results are of cells, not sentences. */
  workbook?: true;
  /** When it came or was last checked, ISO 8601 UTC. */
  at: string;
  state: CheckItemState;
  /** The files added with it: its check waits until they are read. */
  addedWith?: ReadonlySet<string>;
}

export interface HomeSavedWord {
  mindId: string;
  path: string;
  at: number;
}

export type HomeNextStep =
  | { kind: "check" | "look" | "export"; note: HomeNote; count: number; again?: true }
  | { kind: "check" | "look"; file: HomeFile; count: number; again?: true }
  | { kind: "exported"; saved: HomeSavedWord };

/** A file's step: look at what its check found, or Check it, what is out of date or left of it; none while it runs. */
function fileStepOf(file: HomeFile): HomeNextStep | null {
  const { state } = file;
  if (state.kind === "not-checked") return { kind: "check", file, count: 0 };
  if (state.kind !== "checked") return null;
  if (state.look > 0) return { kind: "look", file, count: state.look };
  if (state.outdated) return { kind: "check", file, count: state.outdated, again: true };
  if (state.partly) return { kind: "check", file, count: 0 };
  return null;
}

/**
 * The one step Home offers, from the User's most recently updated note and the file last
 * handed over or added to be checked. After the first export of a note of their own, only the
 * note's check states show, and an export this session stands in until it is opened.
 */
export function chooseHomeNextStep({
  note,
  file = null,
  exported,
  saved,
}: {
  note: HomeNote | null;
  file?: HomeFile | null;
  exported: boolean;
  saved: HomeSavedWord | null;
}): HomeNextStep | null {
  if (saved) return { kind: "exported", saved };
  const fileStep = file && fileStepOf(file);
  if (fileStep && file && (!note || file.at > note.mind.updatedAt)) return fileStep;
  if (!note) return null;
  // A run in flight, or one that gave no marks, has its own line in the note: Home would say it twice.
  if (note.busy || note.problem) return null;
  // Readiness is the shared state's: an unread file in a narrowed check's own scope keeps the
  // note amber even with every claim checked. Without that state, never call the note ready.
  if (note.state === undefined) return { kind: "look", note, count: 0 };
  if (note.state === null) return null;
  if (note.state.kind === "needs-look") return { kind: "look", note, count: note.state.look };
  if (note.state.kind === "not-checked") {
    const count = note.health.toCheck.length;
    if (count === 0) return null;
    return allOutdated(note.state)
      ? { kind: "check", note, count: note.state.notChecked, again: true }
      : { kind: "check", note, count };
  }
  // A sentence a change left to check keeps the note from being ready to send, and the count is
  // that one: a sentence a check cannot settle is the badge's caveat, not work Check can do (#2313).
  if (note.state.needsCheck > 0) {
    return { kind: "check", note, count: note.state.needsCheck };
  }
  // Not ready to send while a sentence is Supported, not yet cited: its Add is in the Note (#3019).
  if (note.state.kind === "not-yet-cited") return null;
  return exported ? null : { kind: "export", note, count: 0 };
}
