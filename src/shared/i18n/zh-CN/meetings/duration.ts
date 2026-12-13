import type { messages as english } from "../../en/meetings/duration";

export const messages = {
  "meetings.duration.hours": "{hours} 小时 {minutes} 分钟",
  "meetings.duration.minutes": "{count} 分钟",
  "meetings.duration.seconds": "{count} 秒",
} satisfies Record<keyof typeof english, string>;
