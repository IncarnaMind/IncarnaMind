/** What the marks of a check's document count, a Note's or a file's, as every list tells its state. */
import type * as Y from "yjs";
import { mindCheckOf, readWhole } from "../../../shared/mindCheck";
import { verificationOf } from "../../../shared/verification";
import { NotFoundError } from "../../errors";
import type { CheckMarks } from "./checkItemsOptions";
import { newestCheckedAt } from "./newestCheck";

export interface CheckMarksOptions {
  marked(targetId: string): {
    checking: number;
    judged: number;
    needLook: readonly { result: string }[];
    notFound?: number;
    /** Its results out of date, and how many of them needed a look. */
    outdated: { all: number; look: number };
    formulas: { differ: readonly unknown[] } | null;
  };
  peek<T>(targetId: string, read: (fragment: Y.XmlFragment) => T): T;
  /** How many of its sentences hold no mark. */
  unmarked(targetId: string): number;
}

/** Null when there is no such document. */
export function createCheckMarks({ marked, peek, unmarked }: CheckMarksOptions) {
  // Counting reads every line, and every list asks again: a count stands until its document changes.
  const counts = new WeakMap<Y.Doc, number>();
  const unmarkedIn = (targetId: string, doc: Y.Doc): number => {
    const known = counts.get(doc);
    if (known !== undefined) return known;
    const count = unmarked(targetId);
    counts.set(doc, count);
    doc.once("update", () => counts.delete(doc));
    return count;
  };
  return (targetId: string): CheckMarks | null => {
    try {
      const { checking, judged, needLook, notFound = 0, outdated, formulas } = marked(targetId);
      // As the file's own card counts: what a check couldn't settle apart, a formula that differs in.
      const look =
        needLook.filter(({ result }) => result !== "not-checked").length +
        outdated.look +
        (formulas?.differ.length ?? 0);
      const { at, doc } = peek(targetId, (fragment) => ({
        at: newestCheckedAt(fragment, ({ state }) => state !== "checking"),
        // A file's text stays as it was checked; a Note's sentences written since leave it checked.
        doc:
          fragment.doc && (verificationOf(fragment.doc) || !readWhole(mindCheckOf(fragment.doc)))
            ? fragment.doc
            : null,
      }));
      const partly = judged > 0 && doc !== null && unmarkedIn(targetId, doc) > 0;
      return {
        checking,
        judged,
        look,
        ...(notFound > 0 && { notFound }),
        at,
        partly,
        outdated: outdated.all - outdated.look,
      };
    } catch (error) {
      if (error instanceof NotFoundError) return null;
      throw error;
    }
  };
}
