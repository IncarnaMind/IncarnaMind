import type { messages as english } from "../../en/error/question";

export const messages = {
  "error.question.analyseChoice": "问题是否可以分析数据只能是 true 或 false。",
  "error.question.empty": "先输入问题，再提问。",
  "error.question.folderInFront": "前置文件夹必须是文件夹的 id，或为 null。",
  "error.question.model": "无法使用这个模型，请选择其他模型。",
} satisfies Record<keyof typeof english, string>;
