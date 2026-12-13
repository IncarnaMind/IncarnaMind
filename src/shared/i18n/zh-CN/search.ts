import type { messages as english } from "../en/search";

export const messages = {
  "search.count": "{count} 次搜索",
  "search.details": "搜索详情",
  "search.done": "已搜索你的文档",
  "search.failed": "搜索文档失败",
  "search.noResults": "未找到结果",
  "search.query": "“{query}”",
  "search.results": "{count} 个段落",
  "search.results.one": "1 个段落",

  "search.running": "正在搜索你的文档…",
} satisfies Record<keyof typeof english, string>;
