import type { messages as english } from "../../en/claim/forecast";

export const messages = {
  "claim.forecast": "文档只是作出预测，没有说这一定会发生",
} satisfies Record<keyof typeof english, string>;
