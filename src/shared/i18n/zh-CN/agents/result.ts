import type { messages as english } from "../../en/agents/result";

export const messages = {
  "agents.result.changeBox":
    "第 {sentences} 句的修改没有保留：它的回答是勾选了哪个方框，改文字改不了它。如果解释里没有写明应勾选哪一个，请用同样的结论重新交回这一句，并在解释里写明。",
  "agents.result.changeNotOneCell":
    "第 {sentences} 句的修改没有保留：这是表格中的一行，要替换的文字不在其中某一个单元格里。如需给出修改，请为这一行重新交回同样的结论，replace 照某一个单元格的原文逐字复制，不带列标题；单元格文字较短时，复制整个单元格。",
  "agents.result.shortened": "为免结果过长，已缩短以下字段：{fields}。{where}",
  "agents.result.whereApp": "请在 IncarnaMind 中查看完整内容。",
  "agents.result.whereCanvas": "调用 read_canvas 可读取完整页面，或在 IncarnaMind 中查看。",
  "agents.result.whereDocument":
    "调用 read_passages（演示文稿用 read_deck）可读取完整文档，或在 IncarnaMind 中查看完整名称。",
  "agents.result.whereNote": "调用 read_mind 可读取完整笔记，或在 IncarnaMind 中查看完整名称。",
} satisfies Record<keyof typeof english, string>;
