import type { messages as english } from "../../en/meetings/setUp";

export const messages = {
  "meetings.setUp.group": "设置其他转写服务",
  "meetings.setUp.line": "用你的 {provider} 密钥实时转写会议",
  "meetings.setUp.ownServer": "在你自己的服务器上",
  "meetings.setUp.row": "使用 {provider}…",
} satisfies Record<keyof typeof english, string>;
