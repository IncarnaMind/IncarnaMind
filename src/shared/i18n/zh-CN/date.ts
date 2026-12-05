import type { messages as english } from "../en/date";

export const messages = {
  "date.hoursAgo": "{count} 小时前",
  "date.justNow": "刚刚",
  "date.minutesAgo": "{count} 分钟前",
  "date.today": "今天 {time}",
  "date.yesterday": "昨天",
  "date.yesterday.ago": "昨天",
} satisfies Record<keyof typeof english, string>;
