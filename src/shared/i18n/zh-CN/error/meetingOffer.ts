import type { messages as english } from "../../en/error/meetingOffer";

export const messages = {
  "error.meetingOffer.gone": "这条会议提醒已失效。",
  "error.meetingOffer.link": "已开始录音，但会议链接未能打开：请从日历打开。",
} satisfies Record<keyof typeof english, string>;
