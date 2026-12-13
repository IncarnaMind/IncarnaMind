import type { messages as english } from "../en/read";

export const messages = {
  "read.tryAgain": "重试",
} satisfies Record<keyof typeof english, string>;
