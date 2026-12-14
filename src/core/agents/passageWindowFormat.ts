import type { WindowedPassage } from "../documents/search";
import type { AgentPassage } from "./access";
import {
  formatCitedTimedText,
  formatCitedWindow,
  type PassageCiteRegistry,
  type PassagePlace,
} from "./passageCites";

export interface PassageWindowFormatterDeps {
  passageReading(
    passage: WindowedPassage,
    window: { start: number; end: number },
  ): { location: string | null; timedText?: string };
  notCited(passageId: string): boolean;
  indexPassage(
    pairingId: string,
    passageId: string,
    contentHash: string,
    text: string,
    place: PassagePlace,
  ): ReturnType<PassageCiteRegistry["indexPassage"]>;
  placeOf(passage: WindowedPassage): PassagePlace;
}

/** Formats one Passage window for an agent result, attaching sentence cite handles when cited (#4232). */
export function formatAgentPassageWindow(
  deps: PassageWindowFormatterDeps,
  pairingId: string,
  passage: WindowedPassage,
  window: { start: number; end: number },
  cited: boolean,
  foundLocation?: string | null,
  rawTextShown?: string,
): AgentPassage {
  const reading = deps.passageReading(passage, window);
  let textShown =
    rawTextShown ??
    (window.start === 0 && window.end === passage.text.length
      ? passage.text
      : `${window.start > 0 ? "…" : ""}${passage.text.slice(window.start, window.end).trim()}${window.end < passage.text.length ? "…" : ""}`);
  let timedShown = reading.timedText;
  if (cited && !deps.notCited(passage.passageId)) {
    const indexed = deps.indexPassage(
      pairingId,
      passage.passageId,
      passage.contentHash,
      passage.text,
      deps.placeOf(passage),
    );
    textShown = formatCitedWindow(passage.text, window.start, window.end, indexed, true);
    if (timedShown !== undefined) {
      timedShown = formatCitedTimedText(timedShown, indexed);
    }
  }
  return {
    passageId: passage.passageId,
    documentId: passage.documentId,
    document: passage.documentName,
    ...(timedShown !== undefined && { timedText: timedShown }),
    location: foundLocation !== undefined ? foundLocation : reading.location,
    text: textShown,
  };
}

/** Binds Passage window formatting to one `createAgentAccess` instance (#4232). */
export function createPassageWindowFormatter(deps: PassageWindowFormatterDeps) {
  return (
    pairing: { id: string },
    passage: WindowedPassage,
    window: { start: number; end: number },
    cited: boolean,
    foundLocation?: string | null,
    rawTextShown?: string,
  ): AgentPassage =>
    formatAgentPassageWindow(deps, pairing.id, passage, window, cited, foundLocation, rawTextShown);
}
