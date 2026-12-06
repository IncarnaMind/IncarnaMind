import type { messages as english } from "../en/checkFaster";

export const messages = {
  "checkFaster.line": "用 {model} 更快核对",
  "checkFaster.settings": "去设置开启 ›",
} satisfies Record<keyof typeof english, string>;
