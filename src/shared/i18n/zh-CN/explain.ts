import type { messages as english } from "../en/explain";

export const messages = {
  "explain.queued": "这条回答写完后会去解释",
  "explain.queued.cancel": "取消",
} satisfies Record<keyof typeof english, string>;
