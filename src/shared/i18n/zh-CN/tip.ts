import type { messages as english } from "../en/tip";

export const messages = {
  "tip.close": "关闭提示",
} satisfies Record<keyof typeof english, string>;
