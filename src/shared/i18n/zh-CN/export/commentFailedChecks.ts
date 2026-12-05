import type { messages as english } from "../../en/export/commentFailedChecks";

export const messages = {
  "export.commentFailedChecks": "为需要留意的说法添加批注",
  "export.commentFailedChecks.hint": "与文档矛盾、无依据、未找到、未找到引文或需重新核对",
  "export.commentFailedChecks.hint.others": "批注会引用你的文档原文并写出文档名",
} satisfies Record<keyof typeof english, string>;
