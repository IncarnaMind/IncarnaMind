import type { messages as english } from "../../en/export/csv";

export const messages = {
  "export.csv.button": "导出到 CSV",
  "export.csv.command": "将对比表导出到 CSV",
  "export.csv.keywords": "导出 CSV 表格 对比表",
  "export.csv.saving": "正在将对比表导出到 CSV…",
} satisfies Record<keyof typeof english, string>;
