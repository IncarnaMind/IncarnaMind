import type { messages as english } from "../../en/meetings/recording";

export const messages = {
  "meetings.recording.saveTitle": "另存录音",
  "meetings.recording.saved": "已另存录音",
} satisfies Record<keyof typeof english, string>;
