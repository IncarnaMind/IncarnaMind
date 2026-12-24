import type { CheckShare } from "../../answers/checks/judgedOutside";
import type { SingleSentenceCheckScope } from "../askedChecks";
import type { LeftOut } from "./checkedItem";

/** What a check never keeps as evidence, and the sentences it asks again for it. */
export interface UnkeptDeps {
  /** The Documents a check of `targetId` never takes a sentence's evidence from, by why (#5070). */
  leftOutOfCheck?(targetId: string): LeftOut;
  /**
   * Finalizes any sentences still awaiting repair from unretainable evidence when a check ends
   * (#3961): with `within`, only those a check of some sentences was asked for (#4036).
   */
  finalizeUnkept?(
    mindId: string,
    share?: CheckShare,
    runKey?: string,
    within?: SingleSentenceCheckScope,
  ): number;
  /** Clears per-run refusal history when a new check starts on the same connection (#3961). */
  clearOutsideRun?(runKey: string): void;
}
