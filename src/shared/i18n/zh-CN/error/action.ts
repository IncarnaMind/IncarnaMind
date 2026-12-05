import type { messages as english } from "../../en/error/action";

export const messages = {
  "error.action": "无法完成操作：{message}",
  "error.action.plain": "无法完成操作。",
} satisfies Record<keyof typeof english, string>;
