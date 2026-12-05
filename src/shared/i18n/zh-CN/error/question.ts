import type { messages as english } from "../../en/error/question";

export const messages = {
  "error.question.analyseChoice": "问题是否可以分析数据只能是 true 或 false。",
  "error.question.answer": "这个问题不接受这样的回答。",
  "error.question.empty": "先输入问题，再提问。",
  "error.question.folderInFront": "前置文件夹必须是文件夹的 id，或为 null。",
  "error.question.model": "无法使用这个模型，请选择其他模型。",
  "error.question.notInMind": "这个问题不在此笔记中。",
  "error.question.onScreen": "无法确定打开了哪些文档，请重新提问。",
  "error.question.quotes": "无法读取你选中用来提问的文字，请重新选择。",
  "error.question.quotes.tooMany": "一个问题最多针对 {count} 处选中的文字。请删掉一些后再提问。",
} satisfies Record<keyof typeof english, string>;
