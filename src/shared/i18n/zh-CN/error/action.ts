import type { messages as english } from "../../en/error/action";

export const messages = {
  "error.action": "无法完成操作：{message}",
  "error.action.plain": "无法完成操作。",
  "error.serviceSaid": "服务返回的原文：{words}",
} satisfies Record<keyof typeof english, string>;
