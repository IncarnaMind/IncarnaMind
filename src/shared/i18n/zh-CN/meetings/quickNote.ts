import type { messages as english } from "../../en/meetings/quickNote";

export const messages = {
  "meetings.quickNote": "记一笔",
  "meetings.quickNote.add": "记入笔记",
  "meetings.quickNote.added": "已记入笔记 {time}",
  "meetings.quickNote.addedNoTime": "已记入笔记",
  "meetings.quickNote.placeholder": "记一笔…",
} satisfies Record<keyof typeof english, string>;
