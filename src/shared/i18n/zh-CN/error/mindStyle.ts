import type { messages as english } from "../../en/error/mindStyle";

export const messages = {
  "error.mindStyle.invalid": "无法使用这个字体和字号。",
} satisfies Record<keyof typeof english, string>;
