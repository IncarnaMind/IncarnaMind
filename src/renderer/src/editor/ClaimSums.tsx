import type { ClaimCheckAttributes } from "../../../core/api";
import { doesntAddUp, sumLines } from "../../../shared/checkedSums";
import { useT } from "../i18n";

/** What a line's figures come to from others in its table (#2994, #5150); nothing where it has none. */
export function ClaimSums({
  check,
  onWrongRow,
}: {
  check: Pick<ClaimCheckAttributes, "sums">;
  onWrongRow: boolean;
}) {
  const t = useT();
  const lines = [...sumLines(t, check), ...(onWrongRow ? [t("figures.foot.onWrongRow")] : [])];
  return lines.map((line) => (
    <p
      key={line}
      data-testid="claim-sum"
      className={doesntAddUp(check) ? "claim-card-says" : "citation-card-note"}
    >
      {line}
    </p>
  ));
}
