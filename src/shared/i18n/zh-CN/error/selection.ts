import type { messages as english } from "../../en/error/selection";

export const messages = {
  "error.selection.none": "没有选中文字。",
} satisfies Record<keyof typeof english, string>;
