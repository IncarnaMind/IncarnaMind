import type { messages as english } from "../../en/export/pageNumbers";

export const messages = {
  "export.pageNumbers": "页码",
  "export.pageNumbers.hint": "Word 和 PDF 的每页页脚都会显示页码。",
  "export.pageNumbers.wordHint": "只在文件没有自带页脚时添加页码；自带的页眉页脚保持不变。",
} satisfies Record<keyof typeof english, string>;
