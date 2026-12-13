import type { messages as english } from "../../en/agents/find";

export const messages = {
  "agents.find": "搜索",
  "agents.find.none": "没有与“{query}”匹配的智能体。选择“其他智能体”来连接它。",
} satisfies Record<keyof typeof english, string>;
