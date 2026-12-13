import type { messages as english } from "../../en/error/task";

export const messages = {
  "error.task.message": "告诉任务的内容应在 1 到 {max} 个字符之间。",
  "error.task.tell": "这个任务现在无法接收消息。",
} satisfies Record<keyof typeof english, string>;
