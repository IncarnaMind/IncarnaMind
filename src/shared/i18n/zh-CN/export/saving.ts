import type { messages as english } from "../../en/export/saving";

export const messages = {
  "export.saving.line": "正在导出为{format}…",
} satisfies Record<keyof typeof english, string>;
