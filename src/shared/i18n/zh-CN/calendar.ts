import type { messages as english } from "../en/calendar";

export const messages = {
  "calendar.noTitle": "无标题",
  "calendar.page.failure.body": "请关闭此标签页，然后在 IncarnaMind 中重试。",
  "calendar.page.failure.title": "未能连接 {service}",
  "calendar.page.success.body": "你可以关闭此标签页，回到 IncarnaMind。",
  "calendar.page.success.title": "已连接 {service}",
} satisfies Record<keyof typeof english, string>;
