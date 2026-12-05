import type { messages as english } from "../en/text";

export const messages = {
  "text.sentenceBreak": "。",
} satisfies Record<keyof typeof english, string>;
