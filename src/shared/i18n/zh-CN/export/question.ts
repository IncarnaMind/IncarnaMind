import type { messages as english } from "../../en/export/question";

export const messages = {
  "export.question": "问题：",
} satisfies Record<keyof typeof english, string>;
