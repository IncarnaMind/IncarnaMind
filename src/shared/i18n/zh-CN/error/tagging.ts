import type { messages as english } from "../../en/error/tagging";

export const messages = {
  "error.tagging.decisionAccountMissing": "填写 {provider} 的账户信息后才能用它整理。",
  "error.tagging.decisionKeyMissing": "添加你的 {provider} 密钥后才能用它整理。",
} satisfies Record<keyof typeof english, string>;
