import type { ClaimCorrection } from "../../../core/api";
import { shownDocumentName } from "../../../shared/citations";
import type { MessageKey, MessageParams } from "../../../shared/i18n";
import { useT } from "../i18n";
import { useAppStore } from "../store";

/** Past this many characters, the Document's wording doesn't fit on a button. */
const BUTTON_WORDING = 40;

/** "Change to 38.6%", or "Use the Document's wording" where the wording doesn't fit a button. */
export function correctionLabel(
  correction: ClaimCorrection,
  t: (key: MessageKey, params?: MessageParams) => string,
): string {
  const wording = correction.choices[0]?.wording ?? "";
  return wording.length > BUTTON_WORDING
    ? t("claim.useDocumentWording")
    : t("claim.correction", { wording });
}

/** When two Documents disagree, both, the newer first: the correction uses the newer one. */
export function CorrectionConflict({ correction }: { correction: ClaimCorrection }) {
  const t = useT();
  const documents = useAppStore((store) => store.documents);
  const [newer, older] = correction.choices;
  if (!newer || !older) return null;
  return (
    <p data-testid="claim-correction-conflict" className="claim-card-says">
      {t("claim.correction.conflict", {
        newerDocument: shownDocumentName(newer.evidence, documents) ?? "",
        newerWording: newer.wording,
        olderDocument: shownDocumentName(older.evidence, documents) ?? "",
        olderWording: older.wording,
      })}
    </p>
  );
}
