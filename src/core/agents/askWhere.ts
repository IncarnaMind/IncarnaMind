import type { MessageKey, MessageParams } from "../../shared/i18n/types";
import type { FilePlace } from "../answers/checks/filePlaces";
import type { AgentAsk, AskedSentence } from "../api";

export type Say = (key: MessageKey, params?: MessageParams) => string;

export const verdictOf = (asked: AskedSentence, say: Say) =>
  say(`agents.ask.verdict.${asked.verdict}`);

/** Where in its file the claim a check result is on stands ("slide 4"); null when unknown. */
export type WhereOf = (checkId: string | null) => string | null;

export const whereWords = (whereOf: WhereOf, asked: AskedSentence, say: Say): string => {
  const where = whereOf(asked.checkId ?? null);
  return where ? say("agents.ask.request.fixFile.where", { where }) : "";
};

/** A file's request with what to do about the lines its check found nothing for (#5002), said last. */
export function withNotFound<T extends { request: string | null }>(
  made: T,
  ask: AgentAsk,
  say: Say,
): T {
  const asked = ask.kind === "fix" ? ask.sentences : [];
  const numbers = asked.flatMap((each, at) => (each.verdict === "not-found" ? [`${at + 1}`] : []));
  if (numbers.length === 0 || made.request === null) return made;
  const words =
    asked.length === 1
      ? say("agents.ask.request.fixFile.notFound")
      : say("agents.ask.request.fixFileAll.notFound", {
          numbers: numbers.join(say("list.separator")),
        });
  return { ...made, request: `${made.request}\n\n${words}` };
}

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
