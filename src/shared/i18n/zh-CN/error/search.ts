import type { messages as english } from "../../en/error/search";

export const messages = {
  "error.search.limit": "数量必须是 1 到 {max} 之间的整数。",
  "error.search.options": "搜索的选项格式不对。",
  "error.search.place": "搜索的位置无效。",
  "error.search.query": "搜索内容必须是文字。",
} satisfies Record<keyof typeof english, string>;
