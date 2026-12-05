import type { messages as english } from "../../en/error/paste";

export const messages = {
  "error.paste.conversationGone": "粘贴的文本未保存：这个对话已删除。",
  "error.paste.noteGone": "粘贴的文本未保存：这篇笔记已删除。",
} satisfies Record<keyof typeof english, string>;
