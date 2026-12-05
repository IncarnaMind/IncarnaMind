import type { messages as english } from "../../en/error/organize";

export const messages = {
  "error.organize.invalid": "无法识别这次整理请求。请再整理一次。",
} satisfies Record<keyof typeof english, string>;
