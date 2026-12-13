import type { messages as english } from "../../en/claim/unbackedCause";

export const messages = {
  "claim.unbackedCause": "文档分别写了这两件事，但没说前者导致后者。",
} satisfies Record<keyof typeof english, string>;
