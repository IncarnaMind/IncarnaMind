import type { messages as english } from "../en/card";

export const messages = {
  "card.useKey": "使用",
} satisfies Record<keyof typeof english, string>;
