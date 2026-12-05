import type { messages as english } from "../../en/export/unmarked";

export const messages = {
  "export.unmarked.contradicted": "{count} 句与文档矛盾",
  "export.unmarked.notFound": "{count} 句未找到",
  "export.unmarked.one": "有 {list}，导出时没有标记",
  "export.unmarked.other": "有 {list}，导出时没有标记",
  "export.unmarked.recheck": "{count} 句需重新核对",
  "export.unmarked.unsupported": "{count} 句无依据",
  "export.unmarked.word": "改为导出 Word",
} satisfies Record<keyof typeof english, string>;
