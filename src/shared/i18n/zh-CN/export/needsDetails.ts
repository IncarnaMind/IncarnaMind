import type { messages as english } from "../../en/export/needsDetails";

export const messages = {
  "export.needsDetails": "[信息待补充]",
  "export.needsDetails.line.one": "1 个文档缺少作者或日期",
  "export.needsDetails.line.other": "{count} 个文档缺少作者或日期",
  "export.needsDetails.show": "补充信息",
} satisfies Record<keyof typeof english, string>;
