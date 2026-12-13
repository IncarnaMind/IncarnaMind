import type { messages as english } from "../../en/export/markAiText";

export const messages = {
  "export.markAiText": "标出 IncarnaMind 写的内容？",
  "export.markAiText.hint": "标出后，每一段都会加上批注：“由 IncarnaMind 生成”。",
  "export.markAiText.leave": "不标",
  "export.markAiText.mark": "标出",
} satisfies Record<keyof typeof english, string>;
