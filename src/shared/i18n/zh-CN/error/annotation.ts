import type { messages as english } from "../../en/error/annotation";

export const messages = {
  "error.annotation.collect": "请选择要收集的文档、文件夹或颜色。",
  "error.annotation.colour": "这不是可选的高亮颜色。",
  "error.annotation.edit": "需要一条笔记或一种颜色。",
  "error.annotation.needed": "请选择一条高亮。",
  "error.annotation.notFound": "这条高亮已不存在。",
  "error.annotation.notSaved": "无法保存这条高亮。",
  "error.annotation.note.text": "笔记应为文字。",
  "error.annotation.note.tooLong": "笔记最多 {count} 个字符。",
  "error.annotation.refused": "无法高亮：文档中所选位置的文字与之不符。",
  "error.annotation.refused.noText": "无法高亮：文档在该处没有可核对的文字。",
  "error.annotation.refused.pages": "无法高亮：一条高亮最多涵盖两页。",
  "error.annotation.refused.places": "无法高亮：这段文字在文档中出现多处。",
  "error.annotation.search": "搜索需要文字。",
} satisfies Record<keyof typeof english, string>;
