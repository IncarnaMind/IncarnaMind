import type { messages as english } from "../../en/agents/result";

export const messages = {
  "agents.result.shortened": "为免结果过长，已缩短以下字段：{fields}。{where}",
  "agents.result.whereApp": "请在 IncarnaMind 中查看完整内容。",
  "agents.result.whereCanvas": "调用 read_canvas 可读取完整页面，或在 IncarnaMind 中查看。",
  "agents.result.whereDocument":
    "调用 read_passages（演示文稿用 read_deck）可读取完整文档，或在 IncarnaMind 中查看完整名称。",
  "agents.result.whereNote": "调用 read_mind 可读取完整笔记，或在 IncarnaMind 中查看完整名称。",
} satisfies Record<keyof typeof english, string>;
