import { useContext } from "react";
import type { ClaimChange, ClaimCheckAttributes } from "../../../core/api";
import { readClaimChange } from "../../../shared/claimChange";
import { useKeptInsideOf } from "../turnWall";
import { FileCardContext } from "./fileCardContext";

/**
 * The corrected words a file's check gave, which the card only shows; none where they come from a
 * Document kept inside its Folder.
 */
export function useFileCardChange(check: ClaimCheckAttributes): ClaimChange | null {
  const card = useContext(FileCardContext);
  const keptInside = useKeptInsideOf();
  if (!card) return null;
  const read = [check.evidence, ...(check.parts ?? []).flatMap((part) => part.evidence)];
  return read.some((each) => keptInside(each?.documentId ?? null) !== null)
    ? null
    : readClaimChange(check.change);
}
