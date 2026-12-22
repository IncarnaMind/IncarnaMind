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
export const createCheckMarks =
  ({ marked, peek, unmarked }: CheckMarksOptions) =>
  (targetId: string): CheckMarks | null => {
    try {
      const { checking, judged, needLook } = marked(targetId);
      const { at, whole } = peek(targetId, (fragment) => ({
        at: checkedSentences(fragment).reduce<string | null>(
          (newest, { check }) =>
            check.state !== "checking" && (newest === null || check.checkedAt > newest)
              ? check.checkedAt
              : newest,
          null,
        ),
        // A file's text stays as it was checked; a Note's sentences written since leave it checked.
        whole:
          fragment.doc !== null &&
          !verificationOf(fragment.doc) &&
          readWhole(mindCheckOf(fragment.doc)),
      }));
      const partly = judged > 0 && !whole && unmarked(targetId) > 0;
      return { checking, judged, look: needLook.length, at, partly };
    } catch (error) {
      if (error instanceof NotFoundError) return null;
      throw error;
    }
  };
