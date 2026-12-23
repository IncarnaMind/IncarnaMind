import type { AskAgentResult } from "../../core/api";
import { languageNow } from "./i18n";
import { useNotices } from "./notices";

/** What a request by link that holds only the first of the sentences says once it is on its way. */
export interface PartialFix {
  /** How many sentences there are. */
  total: number;
  /** They are a file's of the User's own, which the request only asks corrections for (#4992). */
  corrections?: boolean;
}

export function sayPartialFix(
  went: AskAgentResult["kind"],
  agent: string,
  sent: number,
  { total, corrections = false }: PartialFix,
): void {
  const count = new Intl.NumberFormat(languageNow());
  useNotices
    .getState()
    .confirm(
      `agents.ask.${went === "opened" ? "opened" : "copied"}${corrections ? "PartialCorrections" : "PartialFix"}`,
      { agent, sent: count.format(sent), total: count.format(total) },
    );
}
