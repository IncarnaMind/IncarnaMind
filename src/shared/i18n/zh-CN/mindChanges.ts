import type { messages as english } from "../en/mindChanges";

export const messages = {
  "mindChanges.count.paragraphs": "{count} 个段落",
  "mindChanges.count.paragraphs.one": "1 个段落",
  "mindChanges.count.tables": "{count} 个表格",
  "mindChanges.count.tables.one": "1 个表格",
  "mindChanges.missingNumberRefused.one": "· 有 1 处改动没有做：漏掉了[缺少数字]，也没有算出数字",
} satisfies Record<keyof typeof english, string>;
