import type { messages as english } from "../../en/error/citation";

export const messages = {
  "error.citation.recheckNote": "只能针对引用所在的笔记重新核对引用。",
  "error.citation.recheckPlace": "只能针对引用所在的笔记或对话重新核对引用。",
} satisfies Record<keyof typeof english, string>;
