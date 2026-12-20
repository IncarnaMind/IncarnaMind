import type { messages as english } from "../../en/agents/create";

export const messages = {
  "agents.create.done":
    "新笔记已写入。如果没有其他要求，用一句话说明写了什么以及位置，并写出笔记标题。",
  "agents.create.emptyText": "请填写笔记内容。",
  "agents.create.folder": "给出 folderId：list_minds 列出的文件夹之一。",
  "agents.create.text": "正文",
  "agents.create.tooLong":
    "markdown 超过 {max} 个字符。请先用 create_mind 写入前 {max} 个字符，再用 propose_changes（¶+）添加其余部分，每次调用最多 {max} 个字符。",
} satisfies Record<keyof typeof english, string>;
