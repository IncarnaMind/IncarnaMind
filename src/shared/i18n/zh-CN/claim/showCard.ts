import type { messages as english } from "../../en/claim/showCard";

export const messages = {
  "claim.showCard": "查看这句话的核对结果",
  "claim.nextPlace": "下一处需要留意的地方",
  "claim.previousPlace": "上一处需要留意的地方",
} satisfies Record<keyof typeof english, string>;
