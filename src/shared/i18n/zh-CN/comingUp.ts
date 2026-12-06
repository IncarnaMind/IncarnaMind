import type { messages as english } from "../en/comingUp";

export const messages = {
  "comingUp.attendees": "参会人：{names}",
  "comingUp.command.calendarKeywords":
    "rili 日历 谷歌 google outlook microsoft 365 mac icloud 会议",
  "comingUp.command.choose": "选择日历…",
  "comingUp.command.connect": "连接日历…",
  "comingUp.command.keywords": "jibiji huiyi richeng jijiangkaishi 记笔记 会议 日程 即将开始",
  "comingUp.command.takeNotes": "记笔记：{title}，{time}",
  "comingUp.connect": "连接日历",
  "comingUp.none": "没有即将开始的会议",
  "comingUp.takeNotes": "记笔记",
  "comingUp.takeNotes.label": "为“{title}”记笔记",
  "comingUp.tomorrowAt": "明天 {time}",
} satisfies Record<keyof typeof english, string>;
