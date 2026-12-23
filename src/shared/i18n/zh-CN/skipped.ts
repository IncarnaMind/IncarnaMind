import type { messages as english } from "../en/skipped";

export const messages = {
  "skipped.convert": "用 LibreOffice 转换",
  "skipped.convert.failed": "LibreOffice 无法转换。请在创建它的应用中另存，然后再添加。",
  "skipped.converting": "正在转换…",
  "skipped.count.one": "已跳过 1 个文件",
  "skipped.count.other": "已跳过 {count} 个文件",
  "skipped.file.reason": "：{reason}",
  "skipped.next.brokenLink": "链接指向的文件已不存在：请添加原文件",
  "skipped.next.caj": "请在 CAJViewer 中打印为 PDF，然后再添加",
  "skipped.next.convert": "请用 LibreOffice 把副本转换为 {ext}，然后再添加",
  "skipped.next.docx": "请在 Word 中另存为 .docx，然后再添加",
  "skipped.next.extensionSpaces": "文件名在 {ext} 后有空格：请删除空格，然后再添加",
  "skipped.next.keynote": "请从 Keynote 导出为 PDF，然后再添加",
  "skipped.next.mail": "暂不支持读取邮件：请另存为 PDF 后添加，或把正文粘贴到笔记中",
  "skipped.next.noExtension": "文件名没有扩展名（如 .pdf）：请重命名，然后再添加",
  "skipped.next.numbers": "请从 Numbers 导出为 PDF，然后再添加",
  "skipped.next.other":
    "IncarnaMind 可读取 PDF、Word、Excel、PowerPoint、CSV、Markdown、图片、RTF、HTML 和文本文件",
  "skipped.next.pages": "请从 Pages 导出为 PDF，然后再添加",
  "skipped.next.pptx": "请在 PowerPoint 中另存为 .pptx，然后再添加",
  "skipped.next.recording": "暂时无法添加录音或录像，可以添加转写稿（.vtt）。",
  "skipped.next.unreadable": "无法打开此文件：请确认它能打开，然后再添加",
  "skipped.next.wps.docx": "在 WPS Office 中另存为 .docx 后再添加",
  "skipped.next.wps.pptx": "在 WPS Office 中另存为 .pptx 后再添加",
  "skipped.next.wps.xlsx": "在 WPS Office 中另存为 .xlsx 后再添加",
  "skipped.next.xlsx": "请在 Excel 中另存为 .xlsx，然后再添加",
} satisfies Record<keyof typeof english, string>;
