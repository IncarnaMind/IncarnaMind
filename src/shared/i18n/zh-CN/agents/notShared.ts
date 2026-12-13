import type { messages as english } from "../../en/agents/notShared";

export const messages = {
  "agents.notShared":
    "用户在 IncarnaMind 中还有未共享给你的内容。如果用户问的内容不在这里，请告诉用户可以在“设置 → AI”中共享更多内容给你。",
} satisfies Record<keyof typeof english, string>;
