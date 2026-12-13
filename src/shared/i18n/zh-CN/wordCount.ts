import type { messages as english } from "../en/wordCount";

export const messages = {
  "wordCount.basis.characters": "字符数（含空格）",
  "wordCount.basis.charactersNoSpaces": "字符数（不含空格）",
  "wordCount.basis.words": "词数（中文按字数）",
  "wordCount.menu": "字数统计",
  "wordCount.progress": "已达目标的 {percent}%",
  "wordCount.rule": "英文计词，中日文计字；引用标记和问题不计入。",
  "wordCount.scope": "选中文字时统计选中部分，否则统计整篇笔记。",
  "wordCount.selected": "已选 {selected} / {total} {unit}",
  "wordCount.target": "{count} / {target} {unit}",
  "wordCount.target.invalid": "输入数字，如 8,000 或 3 万。",
  "wordCount.target.label": "目标",
  "wordCount.target.placeholder": "例如 8,000",
  "wordCount.target.remove": "移除目标",
  "wordCount.target.set": "设置",
  "wordCount.total": "{count} {unit}",
  "wordCount.unit.characters": "字",
  "wordCount.unit.characters.one": "字",

  "wordCount.unit.words": "词",
  "wordCount.unit.words.one": "词",
} satisfies Record<keyof typeof english, string>;
