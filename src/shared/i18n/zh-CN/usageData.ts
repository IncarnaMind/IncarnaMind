import type { messages as english } from "../en/usageData";

export const messages = {
  "usageData.card.body": "匿名发送，比如用了哪些功能。绝不包括你的文件、文件名或你的笔记。",
  "usageData.card.decline": "不发送",
  "usageData.card.details": "查看所有事件",
  "usageData.card.example": "例如：",
  "usageData.card.send": "发送",
  "usageData.card.tester.body": "按加入时的约定匿名发送。绝不包括你的文件、文件名或你的笔记。",
  "usageData.card.tester.hide": "隐藏这条提示",
  "usageData.card.tester.switch": "发送使用数据",
  "usageData.card.tester.title": "测试版会发送使用数据",

  "usageData.card.title": "帮助改进 IncarnaMind？",
  "usageData.card.what": "会发送什么",
  "usageData.example.answer": "通话助手用 6 秒给出回复，有 3 处引用，每处都找到了引文",
  "usageData.example.documents": "添加了 2 个文档：一个 PDF 和一个 Word 文件",
  "usageData.example.ownAiCheck":
    "Claude Code 用 15 到 60 秒核对了 6 到 20 句：6 到 20 句有依据，1 到 5 句与文档矛盾",
  "usageData.example.question": "用 Anthropic 的云端模型使用了一次通话助手",
} satisfies Record<keyof typeof english, string>;
