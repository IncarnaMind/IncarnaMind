import type { messages as english } from "../en/tag";

export const messages = {
  "tag.delete": "删除",
  "tag.merge": "合并到…",
  "tag.rename": "重命名",
} satisfies Record<keyof typeof english, string>;
