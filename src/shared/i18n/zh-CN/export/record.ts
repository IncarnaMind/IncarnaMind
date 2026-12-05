import type { messages as english } from "../../en/export/record";

export const messages = {
  "export.record.doneIn": "已保存“{name}”和 CSV 文件到“{folder}”",
} satisfies Record<keyof typeof english, string>;
