import type { messages as english } from "../../en/claim/openCitation";

export const messages = {
  "claim.openCitation": "打开引用 {number}",
} satisfies Record<keyof typeof english, string>;
