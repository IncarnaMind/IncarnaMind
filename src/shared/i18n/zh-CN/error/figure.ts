import type { messages as english } from "../../en/error/figure";

export const messages = {
  "error.figure.checking": "数字仍在核对。核对完成后，请导出核对表。",
  "error.figure.copyIncomplete": "已按纯文本复制，未带核对结果：请重新核对这个数字后再复制。",
  "error.figure.evidenceMissing": "此数字保存的输入不可用：请重新核对或选择其来源。",
  "error.figure.paste": "未能粘贴计算依据：请重新复制这个数字，或粘贴为纯文本。",
} satisfies Record<keyof typeof english, string>;
