import type { messages as english } from "../en/drop";

export const messages = {
  "drop.addFiles": "添加到“{folder}”",
  "drop.addFiles.many": "将 {count} 个文件添加到“{folder}”",
  "drop.addTag": "加上标签“{tag}”",
  "drop.addTag.documents": "为 {count} 个文档加上标签“{tag}”",
  "drop.addToLibrary": "加入资料库",
  "drop.addWebPage": "将网页添加到“{folder}”",
  "drop.beside": "移到这里",
  "drop.importWord": "导入这个 Word 文件",
  "drop.into": "放入其中",
  "drop.moveTo": "移动到“{folder}”",
  "drop.moveTo.conversations": "将 {count} 个对话移动到“{folder}”",
  "drop.moveTo.documents": "将 {count} 个文档移动到“{folder}”",
  "drop.moveTo.items": "将 {count} 项移动到“{folder}”",
  "drop.moveTo.minds": "将 {count} 篇笔记移动到“{folder}”",
  "drop.topLevel": "移到顶层",
} satisfies Record<keyof typeof english, string>;
