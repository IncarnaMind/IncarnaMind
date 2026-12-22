/** What the marks of a check's document count, a Note's or a file's, as every list tells its state. */
import type * as Y from "yjs";
import { mindCheckOf, readWhole } from "../../../shared/mindCheck";
import { verificationOf } from "../../../shared/verification";
import { NotFoundError } from "../../errors";
import { checkedSentences } from "./sentences";

export interface CheckMarks {
  checking: number;
  judged: number;
  look: number;
  /** The newest result's time. */
  at: string | null;
  /** No check read it all, and sentences still wait (#4995). */
  partly: boolean;
}

export interface CheckMarksOptions {
  marked(targetId: string): { checking: number; judged: number; needLook: readonly unknown[] };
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
      const { checking, judged, needLook } = marked(targetId);
      const { at, doc } = peek(targetId, (fragment) => ({
        at: checkedSentences(fragment).reduce<string | null>(
          (newest, { check }) =>
            check.state !== "checking" && (newest === null || check.checkedAt > newest)
              ? check.checkedAt
              : newest,
          null,
        ),
        // A file's text stays as it was checked; a Note's sentences written since leave it checked.
        doc:
          fragment.doc && (verificationOf(fragment.doc) || !readWhole(mindCheckOf(fragment.doc)))
            ? fragment.doc
            : null,
      }));
      const partly = judged > 0 && doc !== null && unmarkedIn(targetId, doc) > 0;
      return { checking, judged, look: needLook.length, at, partly };
    } catch (error) {
      if (error instanceof NotFoundError) return null;
      throw error;
    }
  };
}
