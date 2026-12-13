import type { messages as english } from "../../en/error/pdf";

export const messages = {
  "error.pdf.notLaidOut": "无法完成 PDF 排版。",
} satisfies Record<keyof typeof english, string>;
