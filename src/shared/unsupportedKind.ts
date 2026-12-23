import type { UnsupportedReason } from "../core/api";
import type { MessageKey, MessageParams } from "./i18n";

type Translate = (key: MessageKey, params?: MessageParams) => string;

/** What a reason the check's own guard found says, in the card's words; null for the AI's own reason. */
export function unsupportedKindText(
  t: Translate,
  u: UnsupportedReason | null | undefined,
): string | null {
  if (!u) return null;
  if (u.kind === "forecast-certainty") return t("claim.forecast");
  if (u.kind === "unbacked-cause") return t("claim.unbackedCause");
  if (u.kind === "units" && u.units)
    return t(
      u.units === "another" ? "claim.unsupported.unitsDiffer" : "claim.unsupported.unitsNotGiven",
    );
  return u.kind === "sign" ? t("claim.unsupported.signDiffers") : null;
}
