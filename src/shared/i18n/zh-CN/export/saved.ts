import type { messages as english } from "../../en/export/saved";

export const messages = {
  "export.saved.change": "更改",
  "export.saved.footnotes.one": "1 个脚注",
  "export.saved.footnotes.other": "{count} 个脚注",
  "export.saved.list.one": "1 个引用列在文末",
  "export.saved.list.other": "{count} 个引用列在文末",
  "export.saved.marked": "已标出 AI 生成的文字",
  "export.saved.unmarked": "未标出 AI 生成的文字",
} satisfies Record<keyof typeof english, string>;
