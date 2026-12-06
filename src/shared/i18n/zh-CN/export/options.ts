import type { messages as english } from "../../en/export/options";

export const messages = {
  "export.options": "导出选项…",
  "export.options.close": "关闭，不保存",
  "export.options.docx": "引用会成为 Word 脚注，写明文档和位置。",
  "export.options.docx.pending": "尚未接受的修订会以 IncarnaMind 的修订写入。",
  "export.options.html": "可在任何浏览器打开，引用变为可跳转的脚注。",
  "export.options.markdown": "引用会成为脚注，问题会保留。",
  "export.options.pdf": "引用会成为脚注，写明文档和位置。",
  "export.options.save": "保存选项",
  "export.options.saveHint": "“导出”和 {shortcut} 将使用这些选项",
  "export.options.share-page": "一个文件，任何人都能用浏览器打开。不会上传任何内容。",
  "export.options.source-pack": "每个引用页面，引文高亮并编号。",
  "export.options.title": "导出选项",
} satisfies Record<keyof typeof english, string>;
