import type { messages as english } from "../../en/error/estimate";

export const messages = {
  "error.estimate.each": "估算只能针对回答或核对。",
  "error.estimate.searches": "估算的联网搜索次数应在 0 到 {max} 之间。",
} satisfies Record<keyof typeof english, string>;
