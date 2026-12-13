import type { messages as english } from "../en/duration";

export const messages = {
  "duration.hours.one": "约 1 小时",
  "duration.hours.other": "约 {count} 小时",
  "duration.minutes.one": "约 1 分钟",
  "duration.minutes.other": "约 {count} 分钟",
  "duration.underMinute": "不到 1 分钟",
} satisfies Record<keyof typeof english, string>;
