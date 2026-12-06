import type { messages as english } from "../en/missingNumber";

export const messages = {
  "missingNumber.tip": "IncarnaMind 未能算出这里的数字，所以没有写入。",
  "missingNumber.words": "[缺少数字]",
} satisfies Record<keyof typeof english, string>;
