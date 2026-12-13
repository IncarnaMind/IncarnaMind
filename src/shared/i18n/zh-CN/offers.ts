import type { messages as english } from "../en/offers";

export const messages = {
  "offers.calendar.label": "日历会议 · {title}",
  "offers.calendar.title": "“{title}”将在 1 分钟后开始",
  "offers.call.body": "{app} 正在使用麦克风",
  "offers.call.title": "你正在通话吗？",
  "offers.dontAsk": "不再因 {app} 询问",
  "offers.end.body": "{seconds} 秒后停止录制",
  "offers.end.keep": "继续录制",
  "offers.end.line": "会议结束了吗？{seconds} 秒后停止录制",
  "offers.end.stopNow": "立即停止",
  "offers.end.title": "会议结束了吗？",
  "offers.kind.call": "检测到通话 · {app}",
  "offers.kind.huddle": "检测到通话 · {app}",
  "offers.kind.meeting": "检测到会议 · {app}",
  "offers.notNow": "暂不",
  "offers.take": "记录会议",
  "offers.turnOn": "开启",
  "offers.turnOn.line": "登录时在菜单栏打开，通话开始时提示你记录会议。",
  "offers.turnOn.line.other": "登录时在系统托盘打开，通话开始时提示你记录会议。",
} satisfies Record<keyof typeof english, string>;
