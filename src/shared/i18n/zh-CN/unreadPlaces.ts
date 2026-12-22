import type { messages as english } from "../en/unreadPlaces";

export const messages = {
  "unreadPlaces.change": "{count} 个含修订的句子",
  "unreadPlaces.change.one": "1 个含修订的句子",
  "unreadPlaces.control": "{count} 个内容控件",
  "unreadPlaces.control.one": "1 个内容控件",
  "unreadPlaces.endnote": "{count} 条尾注",
  "unreadPlaces.endnote.one": "1 条尾注",
  "unreadPlaces.equation": "{count} 个含公式的句子",
  "unreadPlaces.equation.one": "1 个含公式的句子",
  "unreadPlaces.field": "{count} 个域",
  "unreadPlaces.field.one": "1 个域",
  "unreadPlaces.footnote": "{count} 条脚注",
  "unreadPlaces.footnote.one": "1 条脚注",
  "unreadPlaces.heading": "核对未读取的内容",
  "unreadPlaces.notRead": "未读取：{places}",
  "unreadPlaces.show": "{places}：转到第一处",
  "unreadPlaces.table": "{count} 个嵌套表格",
  "unreadPlaces.table.one": "1 个嵌套表格",
  "unreadPlaces.textBox": "{count} 个文本框",
  "unreadPlaces.textBox.one": "1 个文本框",
  "unreadPlaces.word": "核对没有读取这个文件中的以下内容：{places}。",
} satisfies Record<keyof typeof english, string>;
