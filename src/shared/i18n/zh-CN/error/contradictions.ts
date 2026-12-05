import type { messages as english } from "../../en/error/contradictions";

export const messages = {
  "error.contradictions.request": "无法读取这个核对矛盾的请求。",
} satisfies Record<keyof typeof english, string>;
