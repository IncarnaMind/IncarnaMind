import type { messages as english } from "../../en/export/citationStyle";

export const messages = {
  "export.citationStyle": "引用格式",
  "export.citationStyle.default": "中文笔记引用了论文或图书，默认使用此格式",
} satisfies Record<keyof typeof english, string>;
