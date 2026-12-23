import type { AskVerdict } from "../../core/api";
import type { MessageKey } from "../../shared/i18n";

/** The verdict a card's state names in a request to the User's own AI (#3373). */
export const ASKED: Partial<Record<MessageKey, AskVerdict>> = {
  "claim.state.unsupported": "unsupported",
  "claim.state.contradicted": "contradicted",
  "claim.state.notFound": "not-found",
  "claim.state.overstated": "overstated",
  "claim.state.partly-supported": "partly-supported",
  "claim.state.unitsMayDiffer": "units-may-differ",
  "claim.state.doesntAddUp": "doesnt-add-up",
  "claim.state.recordCite": "record-cite",
};
