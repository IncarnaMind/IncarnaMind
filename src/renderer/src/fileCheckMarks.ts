import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { claimHeadStateKey } from "../../shared/claimReason";
import type { MessageKey } from "../../shared/i18n";
import { outOfDateLook } from "../../shared/outOfDate";
import { INLINE_NODE } from "../../shared/sentences";
import type { Verification } from "../../shared/verification";
import { claimWash, markOf, markShown, type ShownClaim } from "./editor/claimChecks";
import { checkedRowCells } from "./editor/rowResults";
import { saidOf } from "./editor/saidWords";
import { saidCell } from "./editor/workbookCells";
import { BETWEEN_CELLS, lookedAt, rowWords } from "./viewer/rowWords";

/** How a sentence's result is drawn beside the file's text. */
export type FileMarkState =
  | "supported"
  | "look"
  | "contradicted"
  | "own-view"
  | "works-out"
  | "checking"
  | "not-checked"
  | "recheck";

export interface FileCheckMark {
  checkId: string;
  /** The line of the file the sentence was read from; null where the check doesn't say. */
  blockId: string | null;
  /** The sentence as the check read it: what is found again in the file's text. */
  text: string;
  /** Its whole row, where one result stands for a table's row: "All stations · 194,500". */
  row?: string;
  /** What its row in the card shows: the words its result is about, with those around them. */
  shown?: string;
  /** The heading it stands under. */
  under?: string;
  state: FileMarkState;
  /** Out of date, of a result that needed a look and is still counted so (`outOfDateLook`). */
  outdatedLook?: true;
  /** Counted apart from needs-a-look in an uncovered workbook or CSV file. */
  notFoundApart?: true;
  /** The page, slide or sheet page the sentence came from; null where the file has none. */
  page: number | null;
  /** What its card is headed with. */
  heading: MessageKey;
  /** Shown only with every result shown (`markShown`). */
  quiet: boolean;
  /** The wash behind its words with every result shown (`claimWash`). */
  wash: string | null;
}

const markStateOf = (claim: ShownClaim): FileMarkState => {
  switch (claim.shown.state) {
    case "supported":
    case "contradicted":
    case "checking":
    case "own-view":
    case "works-out":
    case "not-checked":
      return claim.shown.state;
    case "needs-recheck":
      return "recheck";
    default:
      return "look";
  }
};

/** What the check's marks say, each with the place in the file its sentence came from. */
export function fileCheckMarks(
  claims: readonly ShownClaim[],
  verification: Verification | null,
  root: ProseMirrorNode,
  headings: Readonly<Record<string, string>> = {},
  notFoundApart: ReadonlySet<number> = new Set(),
): FileCheckMark[] {
  // A workbook's cells have a result each, named by its row and column (`cellNamesOf`).
  const byRow = verification?.workbook?.cells === undefined;
  return claims
    .filter((claim) => claim.kind !== "chart")
    .map((claim) => {
      const blockId = claim.place?.blockId ?? null;
      const page = blockId ? (verification?.pages[blockId] ?? null) : null;
      const state = markStateOf(claim);
      const text = claim.sentence.text.replaceAll(INLINE_NODE, "");
      const cells = (read?: typeof saidCell) =>
        byRow ? checkedRowCells(root, claim.sentence.from, read) : null;
      const row = cells()?.join(BETWEEN_CELLS);
      const said = cells(saidCell);
      const words = said?.join(BETWEEN_CELLS) ?? saidOf(claim).replaceAll(INLINE_NODE, "");
      const apart = notFoundApart.has(claim.sentence.from);
      return {
        checkId: claim.check.id,
        blockId,
        text,
        ...(row !== undefined && { row }),
        shown: rowWords(words, lookedAt(words, claim.check, said)),
        ...(blockId && headings[blockId] !== undefined && { under: headings[blockId] }),
        state,
        ...(outOfDateLook(claim.shown, claim.check) && { outdatedLook: true as const }),
        ...(apart && { notFoundApart: true as const }),
        page,
        heading: claimHeadStateKey(claim.shown, claim.check, 0, markOf(claim)),
        quiet: apart || !markShown(claim, false),
        wash: claimWash(claim.shown, claim.check, true),
      };
    });
}
