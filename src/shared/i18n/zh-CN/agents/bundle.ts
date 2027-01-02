import type { messages as english } from "../../en/agents/bundle";

export const messages = {
  "agents.bundle.description": "搜索你在 IncarnaMind 中的文档并引用，每条引文都经过核对。",
} satisfies Record<keyof typeof english, string>;
