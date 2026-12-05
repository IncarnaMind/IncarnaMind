import type { messages as english } from "../../en/export/pack";

export const messages = {
  "export.pack.caption": "此笔记引用的页面。引文已高亮，编号与笔记中的引用一致。",
  "export.pack.column.citation": "引用",
  "export.pack.column.page": "页码",
  "export.pack.column.source": "文档和位置",
  "export.pack.empty": "还没有引用，没有可导出的引用页面。",
  "export.pack.fileName": "{name} - 引用页面合集",
  "export.pack.noPage": "引用时未保存此页，这里只显示引文。",
  "export.pack.notFound": "{number} · 此页未找到引文：“{quote}”",
  "export.pack.picture": "引用页面：{source}",
} satisfies Record<keyof typeof english, string>;
