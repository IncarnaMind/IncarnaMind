import type { messages as english } from "../../en/claim/working";

export const messages = {
  "claim.working.library": "在这台电脑上根据 IncarnaMind 自己的清单数出。{lists}。",
  "claim.working.rows.one": "在这台电脑上根据“{name}”的 {count} 行（{range}）重算。",
  "claim.working.rows.other": "在这台电脑上根据“{name}”的 {count} 行（{range}）重算。",
  "claim.working.show": "查看重算过程",
} satisfies Record<keyof typeof english, string>;
