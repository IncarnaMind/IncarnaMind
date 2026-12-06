import type { messages as english } from "../../en/meetings/question";

export const messages = {
  "meetings.question": "问问这场通话",
  "meetings.question.placeholder": "问问这场通话…",
  "meetings.question.send": "提问",
} satisfies Record<keyof typeof english, string>;
