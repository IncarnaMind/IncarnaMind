import type { messages as english } from "../en/units";

export const messages = {
  "units.gb": "{size} GB",
  "units.kb": "{size} KB",
  "units.mb": "{size} MB",
} satisfies Record<keyof typeof english, string>;
