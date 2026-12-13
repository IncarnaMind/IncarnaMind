import type { messages as english } from "../en/selection";

export const messages = {
  "selection.delete": "删除 {count} 项",
  "selection.moveTo": "将 {count} 项移动到…",
} satisfies Record<keyof typeof english, string>;
