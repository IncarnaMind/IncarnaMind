import type { messages as english } from "../../en/agents/note";

export const messages = {
  "agents.note.added": "{name} 在“{mind}”中添加了 {count} 个段落",
  "agents.note.added.one": "{name} 在“{mind}”中添加了 1 个段落",
  "agents.note.changed": "{name} 修改了“{mind}”中的 {count} 个段落",
  "agents.note.changed.one": "{name} 修改了“{mind}”中的 1 个段落",
  "agents.note.edited": "{name} 修改了“{mind}”",
  "agents.note.nothingToRedo": "{name} 对“{mind}”的修改已没有可重做的内容：它改动的部分已被删除。",
  "agents.note.nothingToUndo": "{name} 对“{mind}”的修改已没有可撤销的内容：它改动的部分已被删除。",
  "agents.note.undoGone": "这次修改已无法撤销。可在笔记的“历史版本”中找到修改前的版本。",
  "agents.note.writtenBy": "{name} 写入，{when}",
  "agents.note.wrote": "{name} 新建了笔记“{mind}”",
} satisfies Record<keyof typeof english, string>;
