import type { messages as english } from "../../en/claim/linkedPage";

export const messages = {
  "claim.linkedPage": "它链接的网页不在你的文档中：{pages}",
  "claim.linkedPages": "它链接的网页不在你的文档中：{pages}",
} satisfies Record<keyof typeof english, string>;
