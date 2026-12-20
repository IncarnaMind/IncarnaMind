import type { messages as english } from "../en/assistant";

export const messages = {
  "assistant.clear": "清空此对话",
  "assistant.cleared": "已清空“{title}”",
  "assistant.fold": "收起助手",
  "assistant.log": "对话“{title}”",
  "assistant.narrow": "窗口较窄，助手已移到底部。",
  "assistant.question.quote": "针对：",
  "assistant.question.quoteGone": "（已删除）",
  "assistant.searchesAll": "搜索全部文档",

  "assistant.writeNote": "把回答写成笔记",
  "assistant.youAsked": "你的问题：",
} satisfies Record<keyof typeof english, string>;
