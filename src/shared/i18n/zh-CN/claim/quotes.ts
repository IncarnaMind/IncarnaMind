import type { messages as english } from "../../en/claim/quotes";

export const messages = {
  "claim.quotes.fold": "把引文收成一行",
  "claim.quotes.show": "查看引文",
} satisfies Record<keyof typeof english, string>;
