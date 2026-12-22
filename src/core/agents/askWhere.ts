import type { MessageKey, MessageParams } from "../../shared/i18n/types";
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
