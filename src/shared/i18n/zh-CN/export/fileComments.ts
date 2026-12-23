import type { messages as english } from "../../en/export/fileComments";

export const messages = {
  "export.earlierComments": "已移除之前核对留下的 {count} 条批注",
  "export.earlierComments.one": "已移除之前核对留下的 1 条批注",
  "export.fileComments.hint.one": "原 Word 文件中的 1 条批注会保留在导出文件中。",
  "export.fileComments.hint.other": "原 Word 文件中的 {count} 条批注会保留在导出文件中。",
  "export.fileComments.one": "已保留原文件中的 1 条批注",
  "export.fileComments.other": "已保留原文件中的 {count} 条批注",
} satisfies Record<keyof typeof english, string>;
