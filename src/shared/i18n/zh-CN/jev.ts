import type { messages as english } from "../en/jev";

export const messages = {
  "jev.settings.title": "TypeSafe Jev",

  "jev.waiting.notice": "“整理和标签”有可用的模型后，会自动打标签。",
} satisfies Record<keyof typeof english, string>;
