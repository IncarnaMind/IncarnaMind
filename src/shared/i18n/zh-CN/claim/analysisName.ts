import type { messages as english } from "../../en/claim/analysisName";

export const messages = {
  "claim.analysisName": "句中没有写明这个数字是{label}",
} satisfies Record<keyof typeof english, string>;
