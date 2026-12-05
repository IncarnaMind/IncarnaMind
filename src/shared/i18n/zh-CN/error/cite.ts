import type { messages as english } from "../../en/error/cite";

export const messages = {
  "error.cite.passage": "找不到这个段落。",
  "error.cite.words": "缺少要查找段落的文字。",
} satisfies Record<keyof typeof english, string>;
