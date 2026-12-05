import type { messages as english } from "../../en/claim/sentence";

export const messages = {
  "claim.sentence": "“{sentence}”",
} satisfies Record<keyof typeof english, string>;
