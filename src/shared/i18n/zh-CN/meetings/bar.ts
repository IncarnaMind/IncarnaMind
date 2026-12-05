import type { messages as english } from "../../en/meetings/bar";

export const messages = {
  "meetings.bar.label": "会议录制",
  "meetings.bar.more": "录制的更多操作",
  "meetings.bar.pause": "暂停录制（{shortcut}）",
  "meetings.bar.paused": "已暂停",
  "meetings.bar.recording": "正在录制",
  "meetings.bar.resume": "继续录制（{shortcut}）",
  "meetings.bar.stop": "停止",
  "meetings.bar.stopLabel": "停止录制",
  "meetings.bar.transcriptSoon": "第一句话转写后即可显示转写稿",
  "meetings.bar.waiting": "正在等待 macOS 授权…",
} satisfies Record<keyof typeof english, string>;
