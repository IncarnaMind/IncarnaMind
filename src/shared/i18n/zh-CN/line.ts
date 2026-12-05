import type { messages as english } from "../en/line";

export const messages = {
  "line.actionKeys": "{label}（{keys}）",
} satisfies Record<keyof typeof english, string>;
