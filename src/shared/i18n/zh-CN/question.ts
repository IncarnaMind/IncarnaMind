import type { messages as english } from "../en/question";

export const messages = {
  "question.context.include": "提问时包含你写的内容",
  "question.fold": "收起回答",

  "question.label": "问题：",
  "question.placeholder": "提一个问题…（输入 @ 选择搜索范围）",
  "question.setUp": "去设置",
  "question.unfold": "展开回答",
} satisfies Record<keyof typeof english, string>;
