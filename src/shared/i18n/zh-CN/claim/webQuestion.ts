import type { messages as english } from "../../en/claim/webQuestion";

export const messages = {
  "claim.webQuestion": "联网搜索支持或反驳这句话的来源：“{sentence}”",
} satisfies Record<keyof typeof english, string>;
