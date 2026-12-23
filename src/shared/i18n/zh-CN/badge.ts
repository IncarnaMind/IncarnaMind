import type { messages as english } from "../en/badge";

export const messages = {
  "badge.checking": "正在核对 {done}/{total}",
  "badge.command.keywords": "核对 引用 矛盾 无依据 说法 句子 说法和引用",
  "badge.next": "下一处",
  "badge.at": "第 {place} 处，共 {count} 处",
  "badge.previous": "上一处",
} satisfies Record<keyof typeof english, string>;
