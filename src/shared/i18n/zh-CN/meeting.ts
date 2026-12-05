import type { messages as english } from "../en/meeting";

export const messages = {
  "meeting.ask.actions": "目前的待办事项",
  "meeting.ask.label": "就这次会议提问",
  "meeting.ask.next": "接下来该问什么？",
  "meeting.ask.recap": "回顾最近 5 分钟",
} satisfies Record<keyof typeof english, string>;
