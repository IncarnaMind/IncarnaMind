import type { messages as english } from "../../en/export/excel";

export const messages = {
  "export.excel.asWritten": "原文：{text}",
  "export.excel.button": "导出到 Excel",
  "export.excel.cell": "单元格",
  "export.excel.command": "将对比表导出到 Excel",
  "export.excel.edited": "已手动修改",
  "export.excel.keywords": "导出 Excel xlsx 表格 对比表 工作簿",
  "export.excel.saving": "正在将对比表导出到 Excel…",
  "export.excel.sources": "来源",
} satisfies Record<keyof typeof english, string>;
