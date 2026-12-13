import type { messages as english } from "../../en/claim/card";

export const messages = {
  "claim.card.label": "句子核对：{state}。{sentence}",
} satisfies Record<keyof typeof english, string>;
