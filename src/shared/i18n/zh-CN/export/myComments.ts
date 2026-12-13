import type { messages as english } from "../../en/export/myComments";

export const messages = {
  "export.myComments.include": "包含",
  "export.myComments.leftOut.one": "你的 1 条批注未包含",
  "export.myComments.leftOut.other": "你的 {count} 条批注未包含",
  "export.myComments.one": "含 1 条批注",
  "export.myComments.other": "含 {count} 条批注",
} satisfies Record<keyof typeof english, string>;
