import type { messages as english } from "../en/noteTabs";

export const messages = {
  "noteTabs.defaultTitle": "标签页 {n}",
  "noteTabs.delete": "删除标签页",
  "noteTabs.deleted": "已删除标签页“{title}”",
  "noteTabs.hide": "隐藏标签页和目录",
  "noteTabs.lastTab": "笔记至少保留一个标签页。",
  "noteTabs.more": "“{title}”的更多操作",
  "noteTabs.moveDown": "下移",
  "noteTabs.moveUp": "上移",
  "noteTabs.moved": "已移动标签页“{title}”",
  "noteTabs.new": "新建标签页…",
  "noteTabs.newInNote": "在此笔记中新建标签页…",
  "noteTabs.open": "打开",
  "noteTabs.panel": "标签页和目录",
  "noteTabs.rename": "重命名",
  "noteTabs.renameField": "重命名“{title}”",
  "noteTabs.show": "显示标签页和目录",
  "noteTabs.unavailable": "这个标签页已不在笔记中。",
} satisfies Record<keyof typeof english, string>;
