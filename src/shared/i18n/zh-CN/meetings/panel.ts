import type { messages as english } from "../../en/meetings/panel";

export const messages = {
  "meetings.panel.close": "关闭浮窗",
  "meetings.panel.collapse": "收起",
  "meetings.panel.collapseCommand": "收起通话助手浮窗",
  "meetings.panel.expand": "展开",
  "meetings.panel.expandCommand": "展开通话助手浮窗",
  "meetings.panel.hidden": "在系统支持时，共享屏幕中不显示",
  "meetings.panel.keysForHelp": "{keys} 获取帮助",
  "meetings.panel.notShown": "通话助手浮窗未显示",
} satisfies Record<keyof typeof english, string>;
