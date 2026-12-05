import type { messages as english } from "../../en/claim/limit";

export const messages = {
  "claim.limit": "可能漏掉义务的变化，比如把“可以”写成“应当”",
} satisfies Record<keyof typeof english, string>;
