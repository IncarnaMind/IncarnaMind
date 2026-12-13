import type { messages as english } from "../en/uncitedCheck";

export const messages = {
  "uncitedCheck.label": "{heading}。{why}",
  "uncitedCheck.why": "这句话没有引用，这条回答读过的段落中也没有依据。",
} satisfies Record<keyof typeof english, string>;
