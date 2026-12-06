import type { Dictionary } from "./types";
import { messages as messagesAThroughF } from "./zh-CN/areas-a-f";
import { messages as messagesGThroughP } from "./zh-CN/areas-g-p";
import { messages as messagesQThroughZ } from "./zh-CN/areas-q-z";

const messages = {
  ...messagesAThroughF,
  ...messagesGThroughP,
  ...messagesQThroughZ,
};

/** Simplified Chinese. `satisfies Dictionary` fails the type-check on a missing or unknown key. */
export const zhCN = messages satisfies Dictionary &
  Record<Exclude<keyof typeof messages, keyof Dictionary>, never>;
