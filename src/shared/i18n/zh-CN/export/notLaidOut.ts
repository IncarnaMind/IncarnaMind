import type { messages as english } from "../../en/export/notLaidOut";

export const messages = {
  "export.notLaidOut": "无法完成 PDF 排版，因此没有保存任何内容。",
} satisfies Record<keyof typeof english, string>;
