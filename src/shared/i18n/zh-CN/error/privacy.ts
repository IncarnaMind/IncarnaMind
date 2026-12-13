import type { messages as english } from "../../en/error/privacy";

export const messages = {
  "error.privacy.usageDataLocalMode": "使用数据保持关闭：已开启“所有内容都留在这台电脑上”。",
} satisfies Record<keyof typeof english, string>;
