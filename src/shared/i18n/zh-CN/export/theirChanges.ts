import type { messages as english } from "../../en/export/theirChanges";

export const messages = {
  "export.theirChanges": "修订",
  "export.theirChanges.accepted": "按全部接受",
  "export.theirChanges.hint.one": "Word 文件中还有 1 处修订待处理。",
  "export.theirChanges.hint.other": "Word 文件中还有 {count} 处修订待处理。",
  "export.theirChanges.shown": "显示修订",
} satisfies Record<keyof typeof english, string>;
