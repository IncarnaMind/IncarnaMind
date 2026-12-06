import type { messages as english } from "../../en/claim/mark";

export const messages = {
  "claim.mark.label": "句子核对：{state}",
} satisfies Record<keyof typeof english, string>;
