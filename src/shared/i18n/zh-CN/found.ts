import type { messages as english } from "../en/found";

export const messages = {
  "found.add": "添加",
  "found.addAll": "全部添加",
  "found.added": "已添加 {count} 个引用",
  "found.added.one": "已添加 1 个引用",
} satisfies Record<keyof typeof english, string>;
