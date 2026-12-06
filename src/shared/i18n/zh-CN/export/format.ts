import type { messages as english } from "../../en/export/format";

export const messages = {
  "export.format": "格式",
  "export.format.docx": "Word（.docx）",
  "export.format.html": "HTML",
  "export.format.markdown": "Markdown（.md）",
  "export.format.pdf": "PDF",
  "export.format.share-page": "可分享的网页（.html）",
  "export.format.source-pack": "PDF 引用页面合集",
} satisfies Record<keyof typeof english, string>;
