import type { messages as english } from "../en/sheet";

export const messages = {
  "sheet.noSavedValue": "无保存的值",
} satisfies Record<keyof typeof english, string>;
