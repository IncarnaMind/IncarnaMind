import type { messages as english } from "../../en/meetings/callHelp";

export const messages = {
  "meetings.callHelp": "通话助手",
  "meetings.callHelp.hide": "隐藏通话助手浮窗",
  "meetings.callHelp.show": "显示通话助手浮窗",
  "meetings.callHelp.showKeys": "显示通话助手浮窗（{keys}）",
} satisfies Record<keyof typeof english, string>;
