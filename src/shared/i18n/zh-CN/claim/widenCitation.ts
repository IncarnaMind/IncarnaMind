import type { messages as english } from "../../en/claim/widenCitation";

export const messages = {
  "claim.widenCitation": "扩展引用",
  "claim.widenCitation.note": "引用只覆盖了其中一部分，这段后面还有内容",
} satisfies Record<keyof typeof english, string>;
