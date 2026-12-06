import type { messages as english } from "../en/origin";

export const messages = {
  "origin.deleted": "来自对话“{title}”，已移到回收站",
  "origin.gone": "来自一个已删除的对话",
  "origin.open": "打开来源对话",
} satisfies Record<keyof typeof english, string>;
