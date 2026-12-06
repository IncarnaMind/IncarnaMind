import type { messages as english } from "../../en/claim/checkedWith";

export const messages = {
  "claim.checkedWith": "由 {model} 核对，{when}",
} satisfies Record<keyof typeof english, string>;
