import type { messages as english } from "../../en/error/calendar";

export const messages = {
  "error.calendar.accountGone": "这个日历账号已不再连接。",
  "error.calendar.askUnanswered": "macOS 没有及时收到是否允许访问日历的回答，请重新连接。",
  "error.calendar.badRequest": "IncarnaMind 读取日历的请求无效，请重试。",
  "error.calendar.calendarGone": "这个日历已不存在。",
  "error.calendar.eventGone": "这场会议已不在你的日历上。",
  "error.calendar.localMode": "无法连接 {service}：已开启“所有内容都留在这台电脑上”。",
  "error.calendar.notOffered": "这个版本的 IncarnaMind 无法连接 {service}。",
  "error.calendar.signIn": "未能连接 {service}，请重试。",
} satisfies Record<keyof typeof english, string>;
