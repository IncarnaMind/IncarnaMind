import type { messages as english } from "../../en/meetings/hint";

export const messages = {
  "meetings.hint.agenda": "写下议程，或想讨论的任何内容…",
  "meetings.hint.notes": "写下会议笔记…",
} satisfies Record<keyof typeof english, string>;
