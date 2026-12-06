import type { messages as english } from "../../en/error/history";

export const messages = {
  "error.history.gone": "该版本已不再保留。",
} satisfies Record<keyof typeof english, string>;
