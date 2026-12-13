import type { messages as english } from "../../en/meetings/mindTitle";

export const messages = {
  "meetings.mindTitle": "会议，{date}",
} satisfies Record<keyof typeof english, string>;
