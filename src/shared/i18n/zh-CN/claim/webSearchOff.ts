import type { messages as english } from "../../en/claim/webSearchOff";

export const messages = {
  "claim.webSearchOff": "开启联网搜索后才能查找。",
  "claim.webSearchOff.action": "打开设置",
} satisfies Record<keyof typeof english, string>;
