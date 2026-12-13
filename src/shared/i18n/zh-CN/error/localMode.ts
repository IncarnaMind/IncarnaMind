import type { messages as english } from "../../en/error/localMode";

export const messages = {
  "error.localMode.stopped": "已停止：所有内容都留在这台电脑上",
} satisfies Record<keyof typeof english, string>;
