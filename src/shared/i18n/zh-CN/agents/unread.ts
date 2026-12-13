import type { messages as english } from "../../en/agents/unread";

export const messages = {
  "agents.unread.group": "{names}（{why}）",
  "agents.unread.line": "已读取 {total} 篇文档中的 {read} 篇。未读取：{names}。",
  "agents.unread.more": "另有 {count} 篇",
  "agents.unread.relist":
    "各部分只包含现在已读取的文档：统计之后才读取的文档，会在每一部分中列出，并说明如何读取。",
  "agents.unread.why.failed": "无法读取",
  "agents.unread.why.noText": "没有文字",
  "agents.unread.why.reading": "仍在读取",
} satisfies Record<keyof typeof english, string>;
