import type { ClaimCheckAttributes } from "../../../core/api";
import { doesntAddUp, sumLines } from "../../../shared/checkedSums";
import { useT } from "../i18n";

/** What the rows above a checked total add to (#2994); nothing for a sentence that is no total. */
export function ClaimSums({ check }: { check: Pick<ClaimCheckAttributes, "sums"> }) {
  const t = useT();
  return sumLines(t, check).map((line) => (
    <p
      key={line}
      data-testid="claim-sum"
      className={doesntAddUp(check) ? "claim-card-says" : "citation-card-note"}
    >
      {line}
    </p>
  ));
}
