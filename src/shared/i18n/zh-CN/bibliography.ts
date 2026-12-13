import type { messages as english } from "../en/bibliography";

export const messages = {
  "bibliography.hide": "隐藏",
  "bibliography.hide.label": "隐藏参考文献",
  "bibliography.title": "参考文献",
} satisfies Record<keyof typeof english, string>;
