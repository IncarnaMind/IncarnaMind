import type { messages as english } from "../en/assistant";

export const messages = {
  "assistant.clear": "清空此对话",
  "assistant.cleared": "已清空“{title}”",
  "assistant.fold": "收起助手",
  "assistant.history": "历史对话",
  "assistant.history.close": "关闭历史对话",
  "assistant.log": "对话“{title}”",
  "assistant.narrow": "窗口较窄，助手已移到底部。",
  "assistant.newChat": "新对话",
  "assistant.place.number": "第 {n} 个",
  "assistant.place.under": "在“{heading}”下",
  "assistant.question.quote": "针对：",
  "assistant.question.quoteGone": "（已删除）",
  "assistant.quote.leftOut": "“{document}”中选中的文字没有发送：那里已没有这些文字。",
  "assistant.quote.leftOut.deleted": "“{document}”中选中的文字没有发送：该文档已被删除。",
  "assistant.searchesAll": "搜索全部文档",
  "assistant.several.headings": "有 {count} 个标题叫“{name}”：{places}。要改哪一个？",
  "assistant.several.paragraphs": "有 {count} 个段落以“{name}”开头：{places}。是哪一个？",
  "assistant.table.unmade": "没能做成表格：内容在下方，未添加到“{mind}”。",
  "assistant.unfold": "展开助手（{shortcut}）",

  "assistant.whichMind": "要改哪篇笔记：{names}还是{last}？",
  "assistant.whichMind.separator": "、",
  "assistant.whichMind.where": "{folder} · {date}编辑",
  "assistant.writeNote": "把回答写成笔记",
  "assistant.youAsked": "你的问题：",
} satisfies Record<keyof typeof english, string>;
