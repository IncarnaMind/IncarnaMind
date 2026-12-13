import type { messages as english } from "../../en/error/firstRun";

export const messages = {
  "error.firstRun.noPicks": "没有可发送的选择。",
  "error.firstRun.work": "这些不是设置里可选的工作类型。",
} satisfies Record<keyof typeof english, string>;
