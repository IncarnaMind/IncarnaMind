import type { messages as english } from "../../en/claim/notYetCited";

export const messages = {
  "claim.notYetCited": "这个段落支持这句话，但尚未添加为引用。",
} satisfies Record<keyof typeof english, string>;
