import type { messages as english } from "../../en/agents/sorting";

export const messages = {
  "agents.sorting.shareTags": "允许共享标签名称",
  "agents.sorting.tagConsent": "允许将这些文档的标签名称发送给 {agent} 使用的 AI 模型吗？",
} satisfies Record<keyof typeof english, string>;
