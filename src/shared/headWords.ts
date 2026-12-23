import type { HeadVerdictWord } from "./claimReason";
import type { MessageKey } from "./i18n";

export const HEAD_WORDS: Readonly<Record<HeadVerdictWord, MessageKey>> = {
  overstated: "claim.why.overstated",
  "partly-supported": "claim.why.partly-supported",
  "units-may-differ": "claim.why.unitsMayDiffer",
  "doesnt-add-up": "claim.why.doesntAddUp",
};
