import type { messages as english } from "../../en/meetings/joined";

export const messages = {
  "meetings.joined": "“{meeting}”已随转写稿移到“{folder}”",
  "meetings.joined.transcript": "“{meeting}”的转写稿已移到“{folder}”，与笔记放在一起",
  "meetings.joined.undo": "撤销",
  "meetings.joined.undone": "“{meeting}”和转写稿已回到原处",
} satisfies Record<keyof typeof english, string>;
