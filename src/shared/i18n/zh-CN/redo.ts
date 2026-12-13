import type { messages as english } from "../en/redo";

export const messages = {
  "redo.nothing": "没有可重做的操作",
  "redo.refused": "无法重做：{reason}",
} satisfies Record<keyof typeof english, string>;
