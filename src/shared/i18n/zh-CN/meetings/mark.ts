import type { messages as english } from "../../en/meetings/mark";

export const messages = {
  "meetings.mark": "标记",
  "meetings.mark.noNote": "无法打开这次会议的笔记。请打开它的笔记后重试。",
  "meetings.mark.title": "在此刻留下标记（{shortcut}）",
} satisfies Record<keyof typeof english, string>;
