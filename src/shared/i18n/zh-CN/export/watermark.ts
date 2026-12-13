import type { messages as english } from "../../en/export/watermark";

export const messages = {
  "export.watermark": "水印",
  "export.watermark.confidential": "机密",
  "export.watermark.confidentialText": "机密",
  "export.watermark.draft": "草稿",
  "export.watermark.draftText": "草稿",
  "export.watermark.hint": "以 Word 自带的水印写入，可在 Word 中修改或删除。",
  "export.watermark.none": "无",
  "export.watermark.words": "自定义文字…",
  "export.watermark.wordsLabel": "水印文字",
} satisfies Record<keyof typeof english, string>;
