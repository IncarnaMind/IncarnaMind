import type { messages as english } from "../../en/claim/says";

export const messages = {
  "claim.says.correction": "文档写的是“{to}”，不是“{from}”。",
} satisfies Record<keyof typeof english, string>;
