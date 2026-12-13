import type { messages as english } from "../../en/error/import";

export const messages = {
  "error.import.fileNotAdded": "无法将这个文件添加为文档。",
  "error.import.filesGone": "这次导入的文件已无法添加。",
  "error.import.noSuchReference": "没有这条还没有文档的引用信息。",
  "error.import.undoGone": "这次导入已无法撤销。",
} satisfies Record<keyof typeof english, string>;
