import type { messages as english } from "../../en/claim/chooseCitation";

export const messages = {
  "claim.chooseCitation": "选择引用…",
  "claim.chooseCitation.cancel": "取消",
  "claim.chooseCitation.find": "查找文档",
  "claim.chooseCitation.for": "用于“{sentence}”",
  "claim.chooseCitation.hint": "选中能支持这句话的文字",
  "claim.chooseCitation.hintCells": "选中能支持这句话的单元格",
  "claim.chooseCitation.keywords": "指定出处 引用 选择 文字",
  "claim.chooseCitation.noMatch": "没有匹配的文档",
  "claim.chooseCitation.other": "选择其他文档…",
  "claim.chooseCitation.purpose":
    "在笔记旁打开文档，选出为某句话作引用的文字；用户说了页码就带上页码",
} satisfies Record<keyof typeof english, string>;
