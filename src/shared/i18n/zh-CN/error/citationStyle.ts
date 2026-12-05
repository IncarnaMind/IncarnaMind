import type { messages as english } from "../../en/error/citationStyle";

export const messages = {
  "error.citationStyle.language": "无法按“{language}”格式化引用：笔记只能是英文或中文。",
} satisfies Record<keyof typeof english, string>;
