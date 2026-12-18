import type { messages as english } from "../en/history";

export const messages = {
  "history.close": "关闭历史版本（Esc）",
  "history.reason.enhance": "完善笔记前",
} satisfies Record<keyof typeof english, string>;
