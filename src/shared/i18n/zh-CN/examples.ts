import type { messages as english } from "../en/examples";

export const messages = {
  "examples.answer": "示例回答 · 无需模型",
  "examples.banner.more": "换一个和你工作更相关的示例：",
  "examples.banner.remove": "移除示例",
  "examples.chip": "示例",
  "examples.group.contracts": "合同",
  "examples.group.credit": "授信报告",
  "examples.group.meetings": "会议",
  "examples.group.papers": "论文",
  "examples.group.reports": "报告",
  "examples.line": "这是一个示例。",
  "examples.line.add": "添加你自己的文件",
  "examples.line.credit": "这是一个示例，其中有一个数字和来源对不上。",
} satisfies Record<keyof typeof english, string>;
