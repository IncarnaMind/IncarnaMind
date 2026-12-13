import type { messages as english } from "../../en/export/table";

export const messages = {
  "export.table.analysis": "由数据分析“{title}”根据{sources}计算得出。",
  "export.table.and": "和",
  "export.table.comma": "、",
  "export.table.source.one": "“{file}”的 {count} 行",
  "export.table.source.other": "“{file}”的 {count} 行",
} satisfies Record<keyof typeof english, string>;
