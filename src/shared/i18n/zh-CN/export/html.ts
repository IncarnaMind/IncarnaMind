import type { messages as english } from "../../en/export/html";

export const messages = {
  "export.html.back": "返回正文",
  "export.html.notes": "脚注",
} satisfies Record<keyof typeof english, string>;
