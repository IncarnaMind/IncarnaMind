import type { MessageKey, MessageParams } from "../../shared/i18n/types";
import type { FilePlace } from "../answers/checks/filePlaces";
import type { AskedSentence } from "../api";

export type Say = (key: MessageKey, params?: MessageParams) => string;

export const verdictOf = (asked: AskedSentence, say: Say) =>
  say(`agents.ask.verdict.${asked.verdict}`);

/** Where in its file the claim a check result is on stands ("slide 4"); null when unknown. */
export type WhereOf = (checkId: string | null) => string | null;

export const whereWords = (whereOf: WhereOf, asked: AskedSentence, say: Say): string => {
  const where = whereOf(asked.checkId ?? null);
  return where ? say("agents.ask.request.fixFile.where", { where }) : "";
};

/** A place as a request names it ("page 3"); null for a Word file, whose sentence is found by its words. */
export function placeWords(place: FilePlace | null, say: Say): string | null {
  switch (place?.kind) {
    case "page":
      return say("agents.handOver.where.page", { n: place.page });
    case "slide":
      return say("agents.handOver.where.slide", { n: place.slide });
    case "cell":
      return place.cell === null
        ? say("agents.handOver.where.sheet", { sheet: place.sheet })
        : say("agents.handOver.where.cell", { sheet: place.sheet, cell: place.cell });
    default:
      return null;
  }
}
