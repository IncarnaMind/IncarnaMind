import type { messages as english } from "../../en/meetings/guide";

export const messages = {
  "meetings.guide.close": "关闭（Esc）",
  "meetings.guide.done.microphone": "好了。停止录制再重新开始，就能录到你的声音。",
  "meetings.guide.done.system": "好了。重启后就能录到电脑声音。",
  "meetings.guide.inline": "在系统设置中打开“{where}”，在列表中找到 IncarnaMind，并打开开关。",
  "meetings.guide.restart": "重启",
  "meetings.guide.step1": "在列表中找到 IncarnaMind。",
  "meetings.guide.step2": "打开开关。",
  "meetings.guide.title.microphone": "允许使用麦克风",
  "meetings.guide.title.system": "允许录制电脑声音",
  "meetings.guide.waiting": "等你操作…",
  "meetings.guide.where.microphone": "隐私与安全性 › 麦克风",
  "meetings.guide.where.system": "隐私与安全性 › 录屏与系统录音",
} satisfies Record<keyof typeof english, string>;
