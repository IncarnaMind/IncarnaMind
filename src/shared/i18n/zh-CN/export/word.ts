import type { messages as english } from "../../en/export/word";

export const messages = {
  "export.word.change": "{author} 的修订“{text}”所在的文字已删除",
  "export.word.change.anonymous": "修订“{text}”所在的文字已删除",
  "export.word.comment": "{author} 的批注“{text}”所在的文字已删除",
  "export.word.comment.anonymous": "批注“{text}”所在的文字已删除",
  "export.word.copy": "“{text}”的副本将以纯文本写入文件",
  "export.word.copy.empty": "图片、形状或其他对象的副本不会写入",
  "export.word.copy.note": "脚注或尾注的副本将作为新脚注写入，不含文字",
  "export.word.edit": "无法写入修改“{text}”，此处保持原样",
  "export.word.kept.both": "你删除的页眉和页脚仍保留在文件中",
  "export.word.kept.footer": "你删除的页脚仍保留在文件中",
  "export.word.kept.header": "你删除的页眉仍保留在文件中",
  "export.word.more.one": "还有 1 处",
  "export.word.more.other": "还有 {count} 处",
  "export.word.notKept.one": "Word 文件中有 1 处未能保留",
  "export.word.notKept.other": "Word 文件中有 {count} 处未能保留",
  "export.word.notKept.separator": "；",
  "export.word.notKept.show": "查看",
  "export.word.notKept.spoken": "：{items}",
  "export.word.signature": "文件内容改动后，数字签名将失效",
} satisfies Record<keyof typeof english, string>;
