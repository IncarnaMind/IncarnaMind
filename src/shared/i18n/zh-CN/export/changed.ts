import type { messages as english } from "../../en/export/changed";

export const messages = {
  "export.changed.footnotes": "引用现在放在脚注里",
  "export.changed.leave": "Word 导出改为不标出 IncarnaMind 写的内容",
  "export.changed.list": "引用现在列在文末",
  "export.changed.mark": "Word 导出改为标出 IncarnaMind 写的内容",
} satisfies Record<keyof typeof english, string>;
