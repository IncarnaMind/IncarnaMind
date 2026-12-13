import type { messages as english } from "../../en/claim/fix";

export const messages = {
  "claim.fix.badge": "按文档修改 {count} 句",
  "claim.fix.doneMany": "已修改 {fixed} 句 · {needsLook} 句仍需留意",
  "claim.fix.needsLook": "改后的句子仍需留意",
} satisfies Record<keyof typeof english, string>;
