import type { messages as english } from "../../en/error/exportMarks";

export const messages = {
  "error.exportMarks.format": "只有 Word 文件和 PDF 有页码和水印。",
  "error.exportMarks.invalid": "无法使用这个页码和水印设置。",
} satisfies Record<keyof typeof english, string>;
