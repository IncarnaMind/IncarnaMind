import { messages as messagesAThroughF } from "./en/areas-a-f";
import { messages as messagesGThroughP } from "./en/areas-g-p";
import { messages as messagesQThroughZ } from "./en/areas-q-z";

/**
 * English: the reference dictionary. Its keys define `MessageKey`; every other
 * language must provide exactly these keys, or the type-check fails.
 * Placeholders look like `{name}`.
 */
export const en = {
  ...messagesAThroughF,
  ...messagesGThroughP,
  ...messagesQThroughZ,
} as const;
