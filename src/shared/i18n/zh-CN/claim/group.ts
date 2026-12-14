import type { messages as english } from "../../en/claim/group";

export const messages = {
  "claim.group.otherwise": "说法不同",
  "claim.group.replaced": "已被替代",
  "claim.group.so": "说法一致",
} satisfies Record<keyof typeof english, string>;
