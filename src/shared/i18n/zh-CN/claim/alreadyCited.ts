import type { messages as english } from "../../en/claim/alreadyCited";

export const messages = {
  "claim.alreadyCited": "已引用",
  "claim.alreadyCited.open": "已引用：打开引用 {number}",
} satisfies Record<keyof typeof english, string>;
