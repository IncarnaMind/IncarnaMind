import type { messages as english } from "../en/figure";

export const messages = {
  "figure.about": "约{value}",
  "figure.no": "否",
  "figure.points": "{value}个百分点",
  "figure.rate": "1 {per} = {value} {of}",
  "figure.times": "{value}倍",
  "figure.yes": "是",
} satisfies Record<keyof typeof english, string>;
