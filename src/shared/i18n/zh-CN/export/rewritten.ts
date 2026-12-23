import type { messages as english } from "../../en/export/rewritten";

export const messages = {
  "export.rewritten.added": "已在“{name}”中添加 {count} 条核对批注",
  "export.rewritten.added.one": "已在“{name}”中添加 1 条核对批注",
  "export.rewritten.copy": "已在副本“{name}”中添加 {count} 条核对批注，因为“{changed}”保存后有改动",
  "export.rewritten.copy.one": "已在副本“{name}”中添加 1 条核对批注，因为“{changed}”保存后有改动",
  "export.rewritten.removed": "已从“{name}”中移除核对批注",
  "export.rewritten.tracked": "“{name}”中，你的修改已显示为修订",
  "export.rewritten.untracked": "“{name}”中，你的修改已改为普通文字",
  "export.rewritten.withoutSources": "“{name}”已不含你的文档引文和文档名",
  "export.rewritten.withoutSources.copy":
    "已另存不含引文和文档名的副本“{name}”，因为“{changed}”保存后有改动",
} satisfies Record<keyof typeof english, string>;
