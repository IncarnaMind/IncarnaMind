import type { messages as english } from "../../en/export/doneIn";

export const messages = {
  "export.doneIn": "已保存“{name}”到“{folder}”",
} satisfies Record<keyof typeof english, string>;
