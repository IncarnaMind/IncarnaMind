import type { messages as english } from "../../en/claim/acceptChange";

export const messages = {
  "claim.acceptChange": "接受修改",
  "claim.acceptChange.command": "接受核对给出的修改",
} satisfies Record<keyof typeof english, string>;
