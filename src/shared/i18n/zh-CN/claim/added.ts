import type { messages as english } from "../../en/claim/added";

export const messages = {
  "claim.added": "这次核对之后新增了 {count} 个文档",
  "claim.added.one": "这次核对之后新增了 1 个文档",
} satisfies Record<keyof typeof english, string>;
