import type { messages as english } from "../../en/export/tells";

export const messages = {
  "export.tells.copyWithout": "复制不含引文和文档名的版本",
  "export.tells.hide": "隐藏文档名",
  "export.tells.many": "写有你的 {count} 个文档名",
  "export.tells.names": "写有文档名{names}",
  "export.tells.quotes": "引用了你的文档原文",
  "export.tells.saveWithout": "保存为不含引文和文档名的版本",
  "export.tells.show": "显示文档名",
} satisfies Record<keyof typeof english, string>;
