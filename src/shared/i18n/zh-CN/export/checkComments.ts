import type { messages as english } from "../../en/export/checkComments";

export const messages = {
  "export.checkComments": "{count} 条核对批注",
  "export.checkComments.add": "添加",
  "export.checkComments.ask": "为需要留意的说法添加批注？批注会引用你的文档原文并写出文档名。",
  "export.checkComments.leave": "不添加",
  "export.checkComments.off": "未添加核对批注",
  "export.checkComments.one": "1 条核对批注",
} satisfies Record<keyof typeof english, string>;
