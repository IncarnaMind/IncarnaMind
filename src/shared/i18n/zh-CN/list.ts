import type { messages as english } from "../en/list";

export const messages = {
  "list.and": "{first} 和 {last}",
  "list.separator": "、",
} satisfies Record<keyof typeof english, string>;
