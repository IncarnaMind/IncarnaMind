import { findInlineQuoteTags, type InlineScanOptions } from "./inlineCitations";
import type { CodeSpanOwnershipDeps } from "./previewCitationCache";

export function findReportableInlineTags(
  texts: readonly string[],
  options: InlineScanOptions,
  pairingId: string,
  passageCites: CodeSpanOwnershipDeps["passageCites"],
) {
  return findInlineQuoteTags(texts, {
    ...options,
    isGivenCodeSpanHandle: (ref) =>
      options.isGivenCodeSpanHandle?.(ref) === true ||
      (ref.passageNumber !== undefined &&
        ref.check !== undefined &&
        !passageCites.ownsExactShortHandle(pairingId, ref.passageNumber, ref.index, ref.check)),
  });
}
