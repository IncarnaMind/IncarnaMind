import type { messages as english } from "../../en/claim/currencyClause";

export const messages = {
  "claim.currencyClause": "文档注明了币种（{source}）：{quote}",
  "claim.currencyClause.noSource": "文档注明了币种：{quote}",
} satisfies Record<keyof typeof english, string>;
