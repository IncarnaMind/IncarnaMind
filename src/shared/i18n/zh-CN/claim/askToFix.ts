import type { messages as english } from "../../en/claim/askToFix";

export const messages = {
  "claim.askToFix": "交给 {agent} 修改",
} satisfies Record<keyof typeof english, string>;
