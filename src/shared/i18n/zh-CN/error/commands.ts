import type { messages as english } from "../../en/error/commands";

export const messages = {
  "error.commands.exportDenied": "未保存任何文件：你没有允许新的文件列表。",
} satisfies Record<keyof typeof english, string>;
